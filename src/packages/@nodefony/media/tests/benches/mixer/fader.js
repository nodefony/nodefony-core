// Un fondu WebGL 2 entre deux textures : le dessin du banc « compose », le
// même dans la page et dans un Worker.
const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = vec2(p.x * .5 + .5, .5 - p.y * .5); gl_Position = vec4(p, 0., 1.); }`;
const FS = `#version 300 es
precision mediump float;
in vec2 uv; uniform sampler2D a; uniform sampler2D b; uniform float t; out vec4 o;
void main() { o = mix(texture(a, uv), texture(b, uv), t); }`;

export function createFader(gl) {
  const shader = (type, text) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VS));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FS));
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
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  gl.uniform1i(gl.getUniformLocation(program, "a"), 0);
  gl.uniform1i(gl.getUniformLocation(program, "b"), 1);
  const mixLoc = gl.getUniformLocation(program, "t");
  return {
    upload(i, source) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        source,
      );
    },
    draw(mix) {
      gl.uniform1f(mixLoc, mix);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  };
}

/** Une cadence de 25 i/s tenue par `setTimeout` ; le retard de chaque tour. */
export function pace(step, late) {
  const t00 = performance.now();
  let next = t00;
  let running = true;
  const tick = () => {
    if (!running) return;
    const now = performance.now();
    // Les 3 premières secondes (démarrage, compilation) hors mesure.
    if (now - t00 > 3000) late.push(now - next);
    if (now - next > 200) next = now;
    next += 40;
    step(now);
    setTimeout(tick, Math.max(0, next - performance.now()));
  };
  tick();
  return () => {
    running = false;
  };
}
