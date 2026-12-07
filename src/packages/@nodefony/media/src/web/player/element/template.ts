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

export const TEMPLATE = `<div part="screen">
<video part="video" playsinline></video>
<canvas part="canvas" hidden></canvas>
<canvas part="still" hidden></canvas>
<div part="spinner" role="status" hidden><span class="sr"></span></div>
<div part="message" role="alert" hidden><p></p><button part="retry" type="button"></button></div>
</div>
<slot name="controls"><div part="controls" role="toolbar" hidden>
<button part="play" type="button"><span aria-hidden="true"></span></button>
<input part="seek" type="range" min="0" step="0.1" value="0">
<span part="time"></span>
<button part="live" type="button" hidden></button>
<button part="mute" type="button"><span aria-hidden="true"></span></button>
<button part="audio" type="button" hidden></button>
<button part="fullscreen" type="button"><span aria-hidden="true">⛶</span></button>
</div></slot>`;

export const STYLE = `:host{display:block;position:relative;background:#000;color:#fff;aspect-ratio:16/9;contain:content;font:14px/1.2 system-ui,sans-serif}
:host([hidden]),[hidden]{display:none!important}
:host(:focus-visible){outline:3px solid #6cf;outline-offset:2px}
:host([data-idle]){cursor:none}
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
[part=controls]{position:absolute;left:0;right:0;bottom:0;display:flex;gap:.25em;align-items:center;padding:.4em .6em;background:linear-gradient(#0000,#000b);transition:opacity .2s}
:host([data-idle]) [part=controls]{opacity:0}
button{font:inherit;color:inherit;background:none;border:0;min-width:2.75em;min-height:2.75em;padding:0 .5em;border-radius:.3em;cursor:pointer}
button:hover{background:#fff2}
[part=retry]{background:#fff;color:#000}
button:focus-visible,input:focus-visible{outline:3px solid #6cf;outline-offset:1px}
[part=seek]{flex:1;min-width:4em;accent-color:#fff}
[part=time]{font-variant-numeric:tabular-nums;white-space:nowrap;padding:0 .4em}`;
