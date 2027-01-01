// Le socle du banc « upload » (voir upload.page.ts) : UNE scène — une image
// plein écran, une seconde en petit dans un coin, comme une incrustation — et
// plusieurs VOIES pour envoyer chaque image à la carte graphique. Chaque étape
// est chronométrée à part ; la cadence tenue est le juge.
//
// Tourne dans un Worker (upload.worker.ts) ou dans la page ("thread=page").

import { nth } from "./nth";

export const UPLOAD_PATHS = [
  "frame",
  "fixed",
  "square",
  "sub",
  "bitmap",
  "small",
  "yuv",
  "rgba",
  "video",
] as const;
export type UploadPath = (typeof UPLOAD_PATHS)[number];
export type UploadSource = VideoFrame | HTMLVideoElement;

export interface IUploadRun {
  readonly path: UploadPath;
  /** Pourquoi la voie n'a pas tourné (capacité absente), sinon null. */
  readonly refusal: string | null;
  readonly turns: number;
  readonly turnsPerS: number;
  /** Moyenne et 95e centile (ms) de chaque étape d'un tour. */
  readonly ms: Readonly<Record<string, readonly [number, number]>>;
  readonly uploads: number;
  readonly glError: number;
  readonly image: string;
  readonly rotation: string;
}

export interface IUploadPixels {
  readonly path: UploadPath;
  readonly refusal: string | null;
  /** Écart à la voie de référence ("frame"), sur toute l'image : le pire, la moyenne, la part des points à plus de 2. */
  readonly max: number;
  readonly mean: number;
  readonly above2: number;
  /** Quelques points (r,g,b), pour comparer d'un navigateur à l'autre. */
  readonly points: readonly string[];
}

/** Les étapes chronométrées d'un tour. */
type Step =
  "prep" | "upload0" | "upload1" | "draw" | "finish" | "output" | "turn";

const W = 1920;
const H = 1080;
/** L'incrustation de la lib : 30 % de la sortie, marge de 4 %, en bas à droite. */
const INSET = [W - 77 - 576, 43, 576, 324] as const;

const VS =
  "attribute vec2 p; varying vec2 uv; void main() { uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }";
const FS_RGB =
  "precision mediump float; varying vec2 uv; uniform sampler2D t0; void main() { gl_FragColor = vec4(texture2D(t0, uv).rgb, 1.0); }";
// Y'CbCr vers R'G'B' : rgb = m × (yuv − o). nv : la chrominance entrelacée (NV12).
const FS_YUV =
  "precision highp float; varying vec2 uv; uniform sampler2D t0; uniform sampler2D t1; uniform sampler2D t2; uniform float nv; uniform mat3 m; uniform vec3 o; void main() { float y = texture2D(t0, uv).r; vec2 c = nv > 0.5 ? texture2D(t1, uv).rg : vec2(texture2D(t1, uv).r, texture2D(t2, uv).r); gl_FragColor = vec4(m * (vec3(y, c) - o), 1.0); }";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const summary = (xs: number[]): readonly [number, number] => {
  if (xs.length === 0) return [0, 0];
  const sorted = xs.toSorted((a, b) => a - b);
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  return [
    Math.round(mean * 100) / 100,
    Math.round((sorted[Math.floor(sorted.length * 0.95)] ?? 0) * 100) / 100,
  ];
};

/** La matrice Y'CbCr → R'G'B' (colonnes) et le décalage, d'après l'espace de l'image. */
const yuvMatrix = (
  space: VideoColorSpace,
  height: number,
): { m: Float32Array; o: Float32Array } => {
  // Sans matrice dite : BT.709 en HD, BT.601 en dessous (l'usage des navigateurs — non vérifié dans une norme).
  const bt601 =
    space.matrix === "smpte170m" ||
    space.matrix === "bt470bg" ||
    (space.matrix === null && height < 720);
  const kr = bt601 ? 0.299 : 0.2126;
  const kb = bt601 ? 0.114 : 0.0722;
  const kg = 1 - kr - kb;
  const full = space.fullRange === true;
  const sy = full ? 1 : 255 / 219;
  const sc = full ? 1 : 255 / 224;
  return {
    m: new Float32Array([
      sy,
      sy,
      sy,
      0,
      ((-2 * kb * (1 - kb)) / kg) * sc,
      2 * (1 - kb) * sc,
      2 * (1 - kr) * sc,
      ((-2 * kr * (1 - kr)) / kg) * sc,
      0,
    ]),
    o: new Float32Array([full ? 0 : 16 / 255, 128 / 255, 128 / 255]),
  };
};

export interface IUploader {
  /** La dernière image de la source i (0 : plein écran, 1 : en petit) ; une VideoFrame est fermée ici. */
  set(i: number, source: UploadSource): void;
  /** finish : gl.finish après le dessin ; onArrival : l'envoi dès l'arrivée de l'image (comme le cœur de la lib), pas au tour. */
  run(
    path: UploadPath,
    ms: number,
    finish: boolean,
    onArrival?: boolean,
  ): Promise<IUploadRun>;
  pixels(path: UploadPath, i: number): Promise<IUploadPixels>;
}

/** Les essais sur la SORTIE : le contexte (alpha, tampon gardé) et la façon de tirer l'image du canvas. */
export interface IUploaderOptions {
  readonly alpha?: boolean;
  readonly keep?: boolean;
  /** "canvas" : new VideoFrame(canvas) (la lib) ; "transfer" : transferToImageBitmap ; "pixels" : readPixels. */
  readonly output?: string;
}

export function createUploader(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  emit: (frame: VideoFrame) => void,
  options: IUploaderOptions = {},
): IUploader {
  const got: RenderingContext | OffscreenRenderingContext | null =
    canvas.getContext("webgl2", {
      alpha: options.alpha === true,
      preserveDrawingBuffer: options.keep === true,
      antialias: false,
      depth: false,
      stencil: false,
    });
  if (!(got instanceof WebGL2RenderingContext))
    throw new Error("WebGL 2 absent");
  const gl = got;
  const program = (fs: string): WebGLProgram => {
    const p = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VS],
      [gl.FRAGMENT_SHADER, fs],
    ] as const) {
      const s = gl.createShader(type);
      if (s === null) throw new Error("shader");
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (gl.getShaderParameter(s, gl.COMPILE_STATUS) !== true)
        throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, "p");
    gl.linkProgram(p);
    if (gl.getProgramParameter(p, gl.LINK_STATUS) !== true)
      throw new Error(gl.getProgramInfoLog(p) ?? "programme");
    gl.useProgram(p);
    for (let k = 0; k < 3; k++)
      gl.uniform1i(gl.getUniformLocation(p, "t" + String(k)), k);
    return p;
  };
  const rgb = program(FS_RGB);
  const yuv = program(FS_YUV);
  const uNv = gl.getUniformLocation(yuv, "nv");
  const uM = gl.getUniformLocation(yuv, "m");
  const uO = gl.getUniformLocation(yuv, "o");
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  /** Les textures d'une source : trois plans au plus. */
  interface ISide {
    tex: (WebGLTexture | null)[];
    /** La taille allouée (voie "sub"). */
    w: number;
    h: number;
    nv: number;
    m: Float32Array | null;
    o: Float32Array | null;
    /** Le tampon de copie, réutilisé. */
    buf: Uint8Array | null;
  }
  const side = (): ISide => ({
    tex: [null, null, null],
    w: 0,
    h: 0,
    nv: 0,
    m: null,
    o: null,
    buf: null,
  });
  let sides = [side(), side()];
  const reset = (): void => {
    for (const s of sides) for (const t of s.tex) gl.deleteTexture(t);
    sides = [side(), side()];
  };
  const texture = (s: ISide, plane: number): void => {
    let t = s.tex[plane] ?? null;
    if (t === null) {
      t = gl.createTexture();
      s.tex[plane] = t;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else gl.bindTexture(gl.TEXTURE_2D, t);
  };
  const buffer = (s: ISide, size: number): Uint8Array => {
    if (s.buf === null || s.buf.byteLength !== size)
      s.buf = new Uint8Array(size);
    return s.buf;
  };

  /** Ce que le navigateur fait d'une image tournée (`rotation`), relevé une fois. */
  let turned = "";
  const probeRotation = (src: VideoFrame): string => {
    const size = (f: VideoFrame): string =>
      String(f.displayWidth) +
      "x" +
      String(f.displayHeight) +
      " points " +
      String(f.visibleRect?.width) +
      "x" +
      String(f.visibleRect?.height);
    if (!("rotation" in src)) return "pas de rotation ; " + size(src);
    try {
      const init: VideoFrameInit & { rotation: number } = { rotation: 90 };
      const f = new VideoFrame(src, init);
      const said = "rotation" in f ? String(f.rotation) : "?";
      const s =
        "tournée de " + said + " : " + size(f) + " ; d'origine " + size(src);
      f.close();
      return s;
    } catch (e) {
      return "rotation refusée : " + String(e);
    }
  };
  let back: Uint8Array | null = null;
  /** L'image de sortie, tirée du canvas. */
  const out = (timestamp: number): VideoFrame => {
    if (options.output === "transfer" && "transferToImageBitmap" in canvas) {
      const bitmap = canvas.transferToImageBitmap();
      const frame = new VideoFrame(bitmap, { timestamp });
      bitmap.close();
      return frame;
    }
    if (options.output === "pixels") {
      back ??= new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, back);
      // À l'envers (l'origine de WebGL est en bas) : le coût seul compte ici.
      return new VideoFrame(back, {
        format: "RGBX",
        codedWidth: W,
        codedHeight: H,
        timestamp,
      });
    }
    return new VideoFrame(canvas, { timestamp });
  };

  const latest: (UploadSource | null)[] = [null, null];
  let described = "";
  let uploads = 0;
  /** Le temps passé hors de l'appel WebGL (copie, ImageBitmap), puis dans l'appel. */
  let prepMs = 0;
  let upMs = 0;

  const isFrame = (s: UploadSource): s is VideoFrame =>
    typeof VideoFrame !== "undefined" && s instanceof VideoFrame;

  /** Envoie l'image de la source i par la voie ; lève "refus : …" si la voie ne s'applique pas. */
  const upload = async (
    path: UploadPath,
    i: number,
    src: UploadSource,
  ): Promise<void> => {
    const s = nth(sides, i, "sources");
    gl.activeTexture(gl.TEXTURE0);
    const t0 = performance.now();
    if (path === "video") {
      if (isFrame(src)) throw new Error("refus : pas de <video> sur ce fil");
      texture(s, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      upMs += performance.now() - t0;
      return;
    }
    if (!isFrame(src)) throw new Error("refus : il faut une VideoFrame");
    if (turned === "") turned = probeRotation(src);
    described =
      String(src.format) +
      " " +
      String(src.codedWidth) +
      "x" +
      String(src.codedHeight) +
      " affichée " +
      String(src.displayWidth) +
      "x" +
      String(src.displayHeight) +
      " " +
      JSON.stringify(src.colorSpace);
    if (path === "frame" || path === "fixed" || (path === "small" && i === 0)) {
      texture(s, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      upMs += performance.now() - t0;
      return;
    }
    if (path === "square") {
      // L'image ré-enveloppée à la taille de ses POINTS : la texture les reçoit
      // tels quels, le dessin les étire (une image à pixels non carrés).
      const r = src.visibleRect;
      const same =
        r === null ||
        (r.width === src.displayWidth && r.height === src.displayHeight);
      const points = same
        ? src
        : new VideoFrame(src, {
            displayWidth: r.width,
            displayHeight: r.height,
          });
      texture(s, 0);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        points,
      );
      if (!same) points.close();
      upMs += performance.now() - t0;
      return;
    }
    if (path === "sub") {
      const w = src.displayWidth;
      const h = src.displayHeight;
      if (s.w !== w || s.h !== h) {
        gl.deleteTexture(s.tex[0] ?? null);
        s.tex[0] = null;
        texture(s, 0);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
        s.w = w;
        s.h = h;
      } else texture(s, 0);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
      upMs += performance.now() - t0;
      return;
    }
    if (path === "bitmap" || path === "small") {
      const bitmap = await (path === "small"
        ? createImageBitmap(src, {
            resizeWidth: INSET[2],
            resizeHeight: INSET[3],
            resizeQuality: "low",
          })
        : createImageBitmap(src));
      const t1 = performance.now();
      texture(s, 0);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        bitmap,
      );
      bitmap.close();
      prepMs += t1 - t0;
      upMs += performance.now() - t1;
      return;
    }
    if (path === "rgba") {
      const w = src.displayWidth;
      const h = src.displayHeight;
      const asRgba: VideoFrameCopyToOptions = { format: "RGBA" };
      let size: number;
      try {
        size = src.allocationSize(asRgba);
      } catch (e) {
        throw new Error("refus : copyTo en RGBA (" + String(e) + ")", {
          cause: e,
        });
      }
      const vw = src.visibleRect?.width ?? w;
      const vh = src.visibleRect?.height ?? h;
      if (size !== vw * vh * 4)
        throw new Error("refus : copyTo ignore le format RGBA");
      const buf = buffer(s, size);
      await src.copyTo(buf, asRgba);
      const t1 = performance.now();
      texture(s, 0);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        vw,
        vh,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        buf,
      );
      prepMs += t1 - t0;
      upMs += performance.now() - t1;
      return;
    }
    // "yuv" : les plans tels que le décodeur les donne, la conversion au shader.
    const format = src.format;
    if (format !== "I420" && format !== "NV12")
      throw new Error("refus : format " + String(format));
    const vw = src.visibleRect?.width ?? src.codedWidth;
    const vh = src.visibleRect?.height ?? src.codedHeight;
    const buf = buffer(s, src.allocationSize());
    const layout = await src.copyTo(buf);
    const t1 = performance.now();
    const cw = (vw + 1) >> 1;
    const ch = (vh + 1) >> 1;
    const nv = format === "NV12";
    layout.forEach((plane, k) => {
      gl.activeTexture(gl.TEXTURE0 + k);
      texture(s, k);
      const two = nv && k === 1;
      gl.pixelStorei(
        gl.UNPACK_ROW_LENGTH,
        two ? plane.stride / 2 : plane.stride,
      );
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        two ? gl.RG8 : gl.R8,
        k === 0 ? vw : cw,
        k === 0 ? vh : ch,
        0,
        two ? gl.RG : gl.RED,
        gl.UNSIGNED_BYTE,
        buf,
        plane.offset,
      );
    });
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.activeTexture(gl.TEXTURE0);
    s.nv = nv ? 1 : 0;
    const matrix = yuvMatrix(src.colorSpace, vh);
    s.m = matrix.m;
    s.o = matrix.o;
    prepMs += t1 - t0;
    upMs += performance.now() - t1;
  };

  const drawSide = (path: UploadPath, i: number): void => {
    const s = nth(sides, i, "sources");
    const [first = null] = s.tex;
    if (first === null) return;
    if (path === "yuv") {
      gl.useProgram(yuv);
      gl.uniform1f(uNv, s.nv);
      if (s.m !== null) gl.uniformMatrix3fv(uM, false, s.m);
      if (s.o !== null) gl.uniform3fv(uO, s.o);
    } else gl.useProgram(rgb);
    for (let k = 0; k < 3; k++) {
      gl.activeTexture(gl.TEXTURE0 + k);
      gl.bindTexture(gl.TEXTURE_2D, s.tex[k] ?? first);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const take = (i: number): UploadSource | null => {
    const src = latest[i] ?? null;
    if (src !== null && isFrame(src)) latest[i] = null;
    return src;
  };
  const fresh = [false, false];
  /** L'image de référence (voie "frame") de chaque source. */
  const refs: (Uint8Array | undefined)[] = [undefined, undefined];

  /** La voie en cours, quand l'envoi se fait dès l'arrivée ("onArrival"). */
  let eager: UploadPath | null = null;
  const eagerMs: number[] = [];
  const eagerMs1: number[] = [];

  return {
    set(i, source) {
      if (eager !== null) {
        const t0 = performance.now();
        // Les voies synchrones seulement : la promesse est déjà tenue.
        void upload(eager, i, source).catch(() => undefined);
        (i === 0 ? eagerMs : eagerMs1).push(performance.now() - t0);
        if (isFrame(source)) source.close();
        uploads++;
        return;
      }
      const old = latest[i] ?? null;
      if (old !== null && isFrame(old)) old.close();
      latest[i] = source;
      fresh[i] = true;
    },
    async run(path, ms, finish, onArrival = false) {
      reset();
      eagerMs.length = 0;
      eagerMs1.length = 0;
      eager =
        onArrival && (path === "frame" || path === "sub" || path === "square")
          ? path
          : null;
      const t: Record<Step, number[]> = {
        prep: [],
        upload0: [],
        upload1: [],
        draw: [],
        finish: [],
        output: [],
        turn: [],
      };
      let refusal: string | null = null;
      uploads = 0;
      let turns = 0;
      while (gl.getError() !== gl.NO_ERROR);
      const from = performance.now();
      let next = from;
      while (performance.now() - from < ms && refusal === null) {
        const t0 = performance.now();
        prepMs = 0;
        upMs = 0;
        for (let i = 0; i < 2; i++) {
          if (!fresh[i]) continue;
          fresh[i] = false;
          const src = take(i);
          if (src === null) continue;
          const before = upMs;
          try {
            // "fixed" : la première image seule — ce qui reste est le coût sans envoi.
            if (path === "fixed" && sides[i]?.tex[0] != null) continue;
            await upload(path, i, src);
            uploads++;
          } catch (e) {
            refusal = e instanceof Error ? e.message : String(e);
          } finally {
            if (isFrame(src)) src.close();
          }
          (i === 0 ? t.upload0 : t.upload1).push(upMs - before);
        }
        const t1 = performance.now();
        gl.viewport(0, 0, W, H);
        drawSide(path, 0);
        gl.viewport(INSET[0], INSET[1], INSET[2], INSET[3]);
        drawSide(path, 1);
        const t2 = performance.now();
        if (finish) gl.finish();
        const t3 = performance.now();
        try {
          emit(out(Math.round(t0 * 1000)));
        } catch (e) {
          refusal = "sortie : " + String(e);
        }
        const t4 = performance.now();
        t.prep.push(prepMs);
        t.draw.push(t2 - t1);
        t.finish.push(t3 - t2);
        t.output.push(t4 - t3);
        t.turn.push(t4 - t0);
        turns++;
        next += 40;
        const left = next - performance.now();
        if (left > 0) await sleep(left);
        else {
          next = performance.now();
          // Laisser passer les messages (les images qui arrivent).
          await sleep(0);
        }
      }
      eager = null;
      const times = { ...t, arrival0: eagerMs, arrival1: eagerMs1 };
      const spent = performance.now() - from;
      return {
        path,
        refusal,
        turns,
        turnsPerS: Math.round((turns * 10000) / spent) / 10,
        ms: Object.fromEntries(
          Object.entries(times).map(([k, xs]) => [k, summary(xs)]),
        ),
        uploads,
        glError: gl.getError(),
        image: described,
        rotation: turned,
      };
    },
    async pixels(path, i) {
      reset();
      const none = { path, max: -1, mean: -1, above2: -1, points: [] };
      const src = take(i);
      if (src === null) return { ...none, refusal: "aucune image" };
      try {
        await upload(path, i, src);
      } catch (e) {
        return { ...none, refusal: e instanceof Error ? e.message : String(e) };
      } finally {
        if (isFrame(src)) src.close();
      }
      gl.viewport(0, 0, W, H);
      drawSide(path, i);
      const px = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const ref = refs[i];
      if (path === "frame" || ref === undefined) refs[i] = px;
      let max = 0;
      let sum = 0;
      let over = 0;
      if (ref !== undefined && path !== "frame")
        for (let k = 0; k < px.length; k++) {
          if ((k & 3) === 3) continue;
          const d = Math.abs((px[k] ?? 0) - (ref[k] ?? 0));
          if (d > max) max = d;
          if (d > 2) over++;
          sum += d;
        }
      const points: string[] = [];
      for (const [x, y] of [
        [100, 100],
        [960, 540],
        [1700, 200],
        [300, 900],
        [1500, 800],
        [960, 100],
      ] as const) {
        const k = ((H - 1 - y) * W + x) * 4;
        points.push(
          String(px[k]) + "," + String(px[k + 1]) + "," + String(px[k + 2]),
        );
      }
      return {
        path,
        refusal: null,
        max,
        mean: Math.round((sum / (W * H * 3)) * 1000) / 1000,
        above2: Math.round((over / (W * H * 3)) * 100000) / 1000,
        points,
      };
    },
  };
}
