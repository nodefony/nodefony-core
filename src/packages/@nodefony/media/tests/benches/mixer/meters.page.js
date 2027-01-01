// 17 vumètres de tailles réelles (6 petits, 6 moyens, 4 hauts, 1 maître),
// 30 LED, un niveau qui change à chaque image : en canvas 2D (`mode=canvas`,
// un par vumètre), en UN canvas WebGL pour la rangée (`webgl`), en calques
// CSS déplacés (`css`). run.mjs mesure le coût par fil pendant 4 s.
//
// ⚠ Au banc isolé, les calques CSS gagnaient ; dans la console (≈ 30
// vumètres) ils ont fait passer le fil de la page de 11,6 % à 41 % (ADR D16).
// Un chiffre d'ici se confirme dans la console (consoleTake --trace).
import { query, start } from "./page";

const { devicePixelRatio, document, requestAnimationFrame } = globalThis;

const SIZES = [
  ...Array.from({ length: 6 }, () => [32, 124]),
  ...Array.from({ length: 6 }, () => [44, 360]),
  ...Array.from({ length: 4 }, () => [20, 880]),
  [60, 880],
];
const SEG = 30;
const CSS = `
#row { display: flex; gap: 10px; align-items: flex-end; padding: 10px; position: relative }
.m { position: relative; background: #222; overflow: hidden }
.seg { position: absolute; inset: 0;
  background: repeating-linear-gradient(to top, #3c3 0 6px, transparent 6px 8px),
    linear-gradient(to top, #3c3 0 70%, #fc3 70% 88%, #f33 88%);
  background-blend-mode: multiply }
.cover { position: absolute; left: 0; right: 0; top: 0; height: 100%;
  background: #222; transform-origin: top; will-change: transform }
#gl { position: absolute; left: 0; top: 0; pointer-events: none }`;

function canvasMeters(els, dpr, levels) {
  const ctxs = els.map((d, i) => {
    const c = document.createElement("canvas");
    c.width = SIZES[i][0] * dpr;
    c.height = SIZES[i][1] * dpr;
    c.style.width = "100%";
    c.style.height = "100%";
    d.append(c);
    return c.getContext("2d");
  });
  return () =>
    ctxs.forEach((g, i) => {
      const { width: w, height: h } = g.canvas;
      const sh = h / SEG;
      g.fillStyle = "#222";
      g.fillRect(0, 0, w, h);
      const lit = Math.round(levels[i] * SEG);
      for (let s = 0; s < SEG; s++) {
        g.fillStyle =
          s >= lit
            ? "#333"
            : s > SEG * 0.88
              ? "#f33"
              : s > SEG * 0.7
                ? "#fc3"
                : "#3c3";
        g.fillRect(1, h - (s + 1) * sh + 1, w - 2, sh - 2);
      }
    });
}

function cssMeters(els, levels) {
  const covers = els.map((d) => {
    const seg = document.createElement("div");
    seg.className = "seg";
    const cover = document.createElement("div");
    cover.className = "cover";
    d.append(seg, cover);
    return cover;
  });
  return () => {
    for (let i = 0; i < covers.length; i++)
      covers[i].style.transform = `scaleY(${(1 - levels[i]).toFixed(3)})`;
  };
}

function webglMeters(row, els, dpr, levels) {
  const c = document.createElement("canvas");
  c.id = "gl";
  row.append(c);
  const r0 = row.getBoundingClientRect();
  c.width = r0.width * dpr;
  c.height = r0.height * dpr;
  c.style.width = `${r0.width}px`;
  c.style.height = `${r0.height}px`;
  const rects = new Float32Array(SIZES.length * 4);
  els.forEach((d, i) => {
    const r = d.getBoundingClientRect();
    rects.set(
      [
        (r.left - r0.left) / r0.width,
        (r.top - r0.top) / r0.height,
        r.width / r0.width,
        r.height / r0.height,
      ],
      i * 4,
    );
  });
  const gl = c.getContext("webgl2", { alpha: true, antialias: false });
  const shader = (type, text) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    return s;
  };
  const n = SIZES.length;
  const p = gl.createProgram();
  gl.attachShader(
    p,
    shader(
      gl.VERTEX_SHADER,
      `#version 300 es
in vec2 corner; uniform vec4 rects[${n}]; out vec2 uv; flat out int id;
void main() { vec4 r = rects[gl_InstanceID]; uv = corner; id = gl_InstanceID;
  vec2 xy = r.xy + corner * r.zw; gl_Position = vec4(xy.x * 2. - 1., 1. - xy.y * 2., 0, 1); }`,
    ),
  );
  gl.attachShader(
    p,
    shader(
      gl.FRAGMENT_SHADER,
      `#version 300 es
precision mediump float; in vec2 uv; flat in int id; uniform float lv[${n}]; out vec4 o;
void main() { float s = (1. - uv.y) * ${SEG}.; float k = floor(s);
  bool lit = k < floor(lv[id] * ${SEG}. + .5); bool gap = fract(s) > .8;
  vec3 c = k > ${SEG}. * .88 ? vec3(1, .2, .2) : k > ${SEG}. * .7 ? vec3(1, .8, .2) : vec3(.2, .8, .2);
  o = gap ? vec4(.13, .13, .13, 1) : lit ? vec4(c, 1) : vec4(.2, .2, .2, 1); }`,
    ),
  );
  gl.linkProgram(p);
  gl.useProgram(p);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const loc = gl.getAttribLocation(p, "corner");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.uniform4fv(gl.getUniformLocation(p, "rects"), rects);
  const lvLoc = gl.getUniformLocation(p, "lv");
  gl.viewport(0, 0, c.width, c.height);
  return () => {
    gl.uniform1fv(lvLoc, levels);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  };
}

start(async () => {
  const mode = query.get("mode") ?? "canvas";
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const row = document.createElement("div");
  row.id = "row";
  document.body.append(row);
  const dpr = Math.min(2, devicePixelRatio);
  const levels = new Float32Array(SIZES.length).fill(0.5);
  const els = SIZES.map(([w, h]) => {
    const d = document.createElement("div");
    d.className = "m";
    d.style.width = `${w}px`;
    d.style.height = `${h}px`;
    row.append(d);
    return d;
  });
  const draw =
    mode === "css"
      ? cssMeters(els, levels)
      : mode === "webgl"
        ? webglMeters(row, els, dpr, levels)
        : canvasMeters(els, dpr, levels);
  const tick = () => {
    for (let i = 0; i < levels.length; i++)
      levels[i] = Math.min(
        1,
        Math.max(0, levels[i] + (Math.random() - 0.5) * 0.2),
      );
    draw();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  // Fini tout de suite : la page anime, run.mjs mesure.
  return { mode, meters: SIZES.length, led: SEG };
});
