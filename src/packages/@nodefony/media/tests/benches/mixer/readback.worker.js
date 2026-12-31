// Voir readback.page.js.
import { mediansOf } from "./stats";

const { VideoFrame, addEventListener, postMessage } = globalThis;

const W = 1920;
const H = 1080;
const BYTES = W * H * 4;
const RING = 3;
const PER_MODE = 60;
const r = {
  drawMs: [],
  videoFrameMs: [],
  readPixelsMs: [],
  bufferStartMs: [],
  bufferReadyAfterMs: [],
  bufferReadMs: [],
  bufferFrameMs: [],
};
let gl = null;
let canvas = null;
let program = null;
let fbo = null;
const latest = [null, null];
const pbos = [];
const pool = Array.from({ length: RING }, () => new Uint8Array(BYTES));
const pending = [];
let skipped = 0;

function setup() {
  gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
  const shader = (type, text) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    return s;
  };
  program = gl.createProgram();
  gl.attachShader(
    program,
    shader(
      gl.VERTEX_SHADER,
      "attribute vec2 p; varying vec2 uv; uniform float fy;" +
        "void main(){ uv = vec2(p.x*.5+.5, .5-p.y*.5); gl_Position = vec4(p.x, p.y*fy, 0., 1.); }",
    ),
  );
  gl.attachShader(
    program,
    shader(
      gl.FRAGMENT_SHADER,
      "precision mediump float; varying vec2 uv; uniform sampler2D a; uniform sampler2D b; uniform float t;" +
        "void main(){ gl_FragColor = vec4(mix(texture2D(a,uv).rgb, texture2D(b,uv).rgb, t), 1.); }",
    ),
  );
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const loc = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  for (let i = 0; i < 2; i++) {
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  gl.uniform1i(gl.getUniformLocation(program, "a"), 0);
  gl.uniform1i(gl.getUniformLocation(program, "b"), 1);
  fbo = gl.createFramebuffer();
  const rb = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, W, H);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferRenderbuffer(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.RENDERBUFFER,
    rb,
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  for (let i = 0; i < RING; i++) {
    const p = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, BYTES, gl.STREAM_READ);
    pbos.push(p);
  }
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
}

/** Le fondu ; vers le FBO (à l'envers : `readPixels` lit de bas en haut). */
function scene(mix, toFbo) {
  for (let i = 0; i < 2; i++) {
    const f = latest[i];
    if (f === null) continue;
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f);
    f.close();
    latest[i] = null;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, toFbo ? fbo : null);
  gl.viewport(0, 0, W, H);
  gl.uniform1f(gl.getUniformLocation(program, "fy"), toFbo ? -1 : 1);
  gl.uniform1f(gl.getUniformLocation(program, "t"), mix);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  if (toFbo) {
    // L'antenne reste montrée : le FBO recopié dans le canvas.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, W, H, 0, H, W, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
  }
}

const frameOf = (bytes, timestamp) =>
  new VideoFrame(bytes, {
    format: "RGBX",
    codedWidth: W,
    codedHeight: H,
    timestamp,
  });

/** Les relectures dont la barrière est passée. */
function collect() {
  for (const p of pending.slice()) {
    const st = gl.clientWaitSync(p.fence, 0, 0);
    if (st !== gl.ALREADY_SIGNALED && st !== gl.CONDITION_SATISFIED) continue;
    r.bufferReadyAfterMs.push(performance.now() - p.at);
    let t = performance.now();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbos[p.slot]);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pool[p.slot]);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    r.bufferReadMs.push(performance.now() - t);
    t = performance.now();
    frameOf(pool[p.slot], p.k).close();
    r.bufferFrameMs.push(performance.now() - t);
    gl.deleteSync(p.fence);
    pending.splice(pending.indexOf(p), 1);
  }
}

let mode = "direct";
let k = 0;
let i = 0;
function tick() {
  const t0 = performance.now();
  const mix = 0.5 + 0.5 * Math.sin(t0 / 500);
  if (mode === "direct") {
    scene(mix, false);
    const t1 = performance.now();
    r.drawMs.push(t1 - t0);
    new VideoFrame(canvas, { timestamp: k }).close();
    r.videoFrameMs.push(performance.now() - t1);
  } else if (mode === "sync") {
    scene(mix, true);
    const t1 = performance.now();
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pool[0]);
    frameOf(pool[0], k).close();
    r.readPixelsMs.push(performance.now() - t1);
  } else {
    collect();
    scene(mix, true);
    const t1 = performance.now();
    if (pending.length < RING) {
      const slot = k % RING;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbos[slot]);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      pending.push({ fence, slot, at: performance.now(), k });
    } else skipped++;
    r.bufferStartMs.push(performance.now() - t1);
  }
  k++;
  if (++i === PER_MODE) {
    i = 0;
    mode = { direct: "sync", sync: "pbo", pbo: "done" }[mode];
  }
  if (mode === "done") {
    postMessage({ ...mediansOf(r), buffersSkipped: skipped });
    return;
  }
  setTimeout(tick, 40);
}

addEventListener("message", ({ data }) => {
  if (data.canvas) {
    canvas = data.canvas;
    setup();
    setTimeout(tick, 200);
    return;
  }
  latest[data.i]?.close();
  latest[data.i] = data.f;
});
