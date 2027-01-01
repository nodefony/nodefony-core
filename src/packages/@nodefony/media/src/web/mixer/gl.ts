/**
 * Le rendu du mélangeur d'images, par le GPU (WebGL 2, sinon WebGL 1) : deux
 * images au plus (la sortante et l'entrante d'une transition), chacune posée
 * entière dans l'image de sortie à ses proportions (bandes noires au besoin),
 * mêlées par fondu, passage par le noir ou volet, puis le fondu au noir de
 * l'écran entier. Un seul dessin ; chaque calque en ajoute un (le même
 * programme, dans son seul rectangle) — rien quand il n'y en a pas. Une
 * composition se dessine de même, calque par calque ; pendant une transition
 * seulement, dans une texture à elle, que la transition mêle comme une source.
 *
 * Les shaders sont en GLSL ES 1.00, que WebGL 2 accepte aussi : un GPU qui
 * n'a que WebGL 1 garde le mélangeur. Mêmes formules que `shareIn`
 * (`media/switcher`) : ce qu'on voit est ce que l'état dit.
 */
import type { ILayer } from "../../switcher/layers";
import type { TransitionKind } from "../../switcher/switcher";
import { fitRect, placeLayer } from "./place";

type TGl = WebGL2RenderingContext | WebGLRenderingContext;

/** Ce qu'un dessin met à l'écran. */
export interface IDraw {
  /** La source à l'antenne (sortante d'une transition), ou `null` : noir. */
  readonly a: string | null;
  /** L'entrante d'une transition, ou `null`. */
  readonly b: string | null;
  /** La transition entre `a` et `b`. */
  readonly kind: TransitionKind;
  /** Avancement de la transition, 0 … 1. */
  readonly position: number;
  /** Fondu au noir de l'écran, 0 … 1. */
  readonly black: number;
  /** Les calques de `a` et de `b` quand ce sont des compositions ; vides : des sources. */
  readonly sceneA: readonly ILayer[];
  /** Voir `sceneA`. */
  readonly sceneB: readonly ILayer[];
  /** Les calques, par-dessus (sous le fondu au noir), du dessous vers le dessus. */
  readonly layers: readonly ILayer[];
}

export interface IRenderer {
  readonly api: "webgl2" | "webgl1";
  /** L'image d'une source devient sa texture ; l'image reste à l'appelant (qui la ferme). */
  upload(
    id: string,
    image: TexImageSource,
    width: number,
    height: number,
  ): void;
  /** La source a-t-elle une texture ? */
  has(id: string): boolean;
  /** Oublie la texture d'une source. */
  forget(id: string): void;
  /**
   * Ajoute une transition : sa fonction `blend` ({@link ITransitionSpec}).
   * Rend `null`, ou ce que la carte graphique lui reproche — rien n'est alors
   * ajouté. Contexte perdu : gardée, compilée à son retour.
   */
  define(kind: string, blend: string): string | null;
  draw(d: IDraw): void;
  /** Le contexte est perdu (GPU réinitialisé) : rien ne se dessine jusqu'au retour. */
  readonly lost: boolean;
  destroy(): void;
}

const VERTEX = `attribute vec2 p;
varying vec2 uv;
void main() {
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

/*
 * `ra`, `rb` : le rectangle de chaque image dans la sortie (x0, y0, x1, y1,
 * en part de la sortie) ; hors de lui, noir. La transition est la fonction
 * `blend` : un programme par transition, le reste commun.
 */
const fragment = (blend: string): string => `precision mediump float;
varying vec2 uv;
uniform sampler2D ta;
uniform sampler2D tb;
uniform vec4 ra;
uniform vec4 rb;
uniform float ha;
uniform float hb;
uniform float p;
uniform float black;
uniform float opacity;
uniform vec2 size;
${blend}
vec3 nfTake(sampler2D t, vec4 r, float has) {
  vec2 q = (uv - r.xy) / (r.zw - r.xy);
  float inside = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  return texture2D(t, clamp(q, 0.0, 1.0)).rgb * inside * has;
}
void main() {
  vec3 c = blend(nfTake(ta, ra, ha), nfTake(tb, rb, hb), uv, p);
  gl_FragColor = vec4(c * (1.0 - black), opacity);
}`;

const blendOf = (body: string): string =>
  `vec3 blend(vec3 a, vec3 b, vec2 uv, float p) {${body}}`;

/** Les transitions livrées ; leurs parts : `TRANSITIONS` (`media/switcher`). */
const BLENDS: readonly (readonly [string, string])[] = [
  ["mix", blendOf("return mix(a, b, p);")],
  [
    "dip",
    blendOf("return p < 0.5 ? a * (1.0 - 2.0 * p) : b * (2.0 * p - 1.0);"),
  ],
  // L'entrante gagne de gauche à droite, son bord adouci sur 2 % de la largeur.
  [
    "wipe",
    blendOf("return mix(b, a, smoothstep(p * 1.02 - 0.02, p * 1.02, uv.x));"),
  ],
];

interface ITexture {
  readonly tex: WebGLTexture;
  width: number;
  height: number;
  /** Son rectangle dans la sortie, recalculé quand sa taille change (pas à chaque dessin). */
  readonly rect: Float32Array;
}

const FULL = new Float32Array([0, 0, 1, 1]);
/** Une texture DESSINÉE a sa première ligne en bas : lue à l'envers. */
const FLIP = new Float32Array([0, 1, 1, 0]);
/** Les textures des deux compositions d'une transition, parmi celles des sources. */
const BAKED_A = "\0a";
const BAKED_B = "\0b";

/** Le programme d'une transition et les lieux de ses uniformes, refaits à chaque (re)création du contexte. */
interface IProgram {
  readonly program: WebGLProgram;
  readonly ra: WebGLUniformLocation | null;
  readonly rb: WebGLUniformLocation | null;
  readonly ha: WebGLUniformLocation | null;
  readonly hb: WebGLUniformLocation | null;
  readonly p: WebGLUniformLocation | null;
  readonly black: WebGLUniformLocation | null;
  readonly opacity: WebGLUniformLocation | null;
}

type GlCanvas = OffscreenCanvas | HTMLCanvasElement;

const CONTEXT: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  powerPreference: "default",
};

const getGl = (canvas: GlCanvas, webgl1: boolean): TGl | null => {
  // Les deux formes de canvas ont les mêmes `getContext` WebGL ; TypeScript les sépare.
  const get = (
    id: "webgl2" | "webgl",
  ): RenderingContext | OffscreenRenderingContext | null =>
    canvas.getContext(id, CONTEXT);
  const gl2 = webgl1 ? null : get("webgl2");
  if (gl2 instanceof WebGL2RenderingContext) return gl2;
  const gl1 = get("webgl");
  return gl1 instanceof WebGLRenderingContext ? gl1 : null;
};

/** Ce navigateur envoie-t-il bien une image en plans ? Une fois par fil ; `null` : pas encore essayé. */
let readsPlanes: boolean | null = null;
/**
 * Une `VideoFrame` I420 faite d'octets (la mire, l'amorce) : Safari 27.2 en
 * envoie des plans à zéro, soit un vert sombre (0, 77, 0), sans erreur GL
 * (mesuré le 2027-01-01 ; NV12 fait d'octets aussi, RGBA non). L'essai : un
 * blanc de 2 × 2, relu dans un contexte à part, rendu aussitôt. À part : relire
 * un point du canvas d'un écran empêche Firefox 162 de montrer ce qui vient
 * d'y être dessiné. Avant le premier rendu : Chrome n'en garde que quatre par
 * Worker, un cinquième perdrait l'antenne.
 */
const checkPlanes = (): boolean => {
  try {
    const gl = new OffscreenCanvas(2, 2).getContext("webgl");
    if (gl === null) return true;
    const white = new VideoFrame(
      new Uint8Array([235, 235, 235, 235, 128, 128]),
      { format: "I420", codedWidth: 2, codedHeight: 2, timestamp: 0 },
    );
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, white);
    white.close();
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      t,
      0,
    );
    const point = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, point);
    const read = gl.isContextLost() || !point.includes(0);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return read;
  } catch {
    // Ni `VideoFrame` ni `OffscreenCanvas` : aucune image en plans à envoyer.
    return true;
  }
};

/**
 * Le rendu sur un canvas (`OffscreenCanvas` dans un Worker, ou celui de la
 * page) ; `null` si le navigateur n'y donne pas WebGL.
 */
export function createRenderer(
  canvas: GlCanvas,
  options: { readonly webgl1?: boolean } = {},
): IRenderer | null {
  readsPlanes ??= checkPlanes();
  const gl = getGl(canvas, options.webgl1 === true);
  if (gl === null) return null;
  const api = gl instanceof WebGL2RenderingContext ? "webgl2" : "webgl1";
  let lost = false;
  const blends = new Map(BLENDS);
  const programs = new Map<string, IProgram>();
  let black: WebGLTexture | null = null;
  let quad: WebGLBuffer | null = null;
  let target: WebGLFramebuffer | null = null;
  const textures = new Map<string, ITexture>();
  /** La place d'un calque et le rectangle de son image, réécrits à chaque dessin. */
  const place: [number, number, number, number] = [0, 0, 0, 0];
  const whole = new Float32Array(4);
  /** Le détour d'une image en plans mal lue, fait au premier besoin. */
  let flat: OffscreenCanvasRenderingContext2D | null = null;

  /** Le shader entre dans `made` dès sa création : refusé, il est supprimé aussi. */
  const compile = (made: WebGLShader[], type: number, source: string): void => {
    const s = gl.createShader(type);
    if (s === null) throw new Error("shader");
    made.push(s);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (gl.getShaderParameter(s, gl.COMPILE_STATUS) !== true)
      throw new Error(`shader : ${gl.getShaderInfoLog(s) ?? ""}`);
  };
  const newTexture = (): WebGLTexture => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    // Des tailles quelconques (non puissances de 2) : ni mipmap ni répétition (WebGL 1).
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };

  /** Une texture à elle : ces points, ou de la place où dessiner (`null`). */
  const blank = (
    width: number,
    height: number,
    points: Uint8Array | null,
  ): WebGLTexture => {
    const t = newTexture();
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      points,
    );
    return t;
  };

  const link = (blend: string): IProgram => {
    const p = gl.createProgram();
    const shaders: WebGLShader[] = [];
    try {
      compile(shaders, gl.VERTEX_SHADER, VERTEX);
      compile(shaders, gl.FRAGMENT_SHADER, fragment(blend));
      for (const s of shaders) gl.attachShader(p, s);
      // Le même rang partout : la géométrie se déclare une fois pour tous.
      gl.bindAttribLocation(p, 0, "p");
      gl.linkProgram(p);
      if (gl.getProgramParameter(p, gl.LINK_STATUS) !== true)
        throw new Error(`programme : ${gl.getProgramInfoLog(p) ?? ""}`);
    } catch (e) {
      gl.deleteProgram(p);
      throw e;
    } finally {
      // Liés ou refusés, les shaders ne servent plus (WebGL §5.14.9).
      for (const s of shaders) gl.deleteShader(s);
    }
    gl.useProgram(p);
    const at = (name: string): WebGLUniformLocation | null =>
      gl.getUniformLocation(p, name);
    gl.uniform1i(at("ta"), 0);
    gl.uniform1i(at("tb"), 1);
    gl.uniform1f(at("opacity"), 1);
    gl.uniform2f(at("size"), canvas.width, canvas.height);
    return {
      program: p,
      ra: at("ra"),
      rb: at("rb"),
      ha: at("ha"),
      hb: at("hb"),
      p: at("p"),
      black: at("black"),
      opacity: at("opacity"),
    };
  };

  /** Programmes, géométrie et texture noire : à la création et au retour du contexte. */
  const init = (): void => {
    programs.clear();
    for (const [kind, blend] of blends)
      try {
        programs.set(kind, link(blend));
      } catch (e) {
        // Une transition à soi refusée au retour du contexte : le fondu la remplace.
        if (kind === "mix") throw e;
      }
    const buf = gl.createBuffer();
    quad = buf;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // Un calque translucide sur ce qui est déjà dessiné.
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    black = blank(1, 1, new Uint8Array([0, 0, 0, 255]));
    gl.viewport(0, 0, canvas.width, canvas.height);
  };
  init();

  const onLost = (e: Event): void => {
    // Annoncer qu'on attend le retour du contexte (WebGL §5.15.2).
    e.preventDefault();
    lost = true;
    target = null;
    textures.clear();
  };
  const onRestored = (): void => {
    lost = false;
    init();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  const bind = (
    unit: number,
    id: string | null,
    rect: WebGLUniformLocation | null,
    has: WebGLUniformLocation | null,
  ): void => {
    const t = id === null ? undefined : textures.get(id);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t === undefined ? black : t.tex);
    gl.uniform4fv(rect, t === undefined ? FULL : t.rect);
    gl.uniform1f(has, t === undefined ? 0 : 1);
  };

  const forget = (id: string): void => {
    const t = textures.get(id);
    if (t === undefined) return;
    textures.delete(id);
    if (!lost) gl.deleteTexture(t.tex);
  };

  /** Des calques sur ce qui est déjà dessiné : le programme du fondu, une image seule, dans la place de chacun. */
  const lay = (
    mix: IProgram,
    layers: readonly ILayer[],
    dark: number,
  ): void => {
    if (layers.length === 0) return;
    gl.useProgram(mix.program);
    // Jamais lue (avancement 0), mais liée, elle pourrait être la texture où l'on dessine.
    bind(1, null, mix.rb, mix.hb);
    gl.uniform1f(mix.p, 0);
    gl.uniform1f(mix.black, dark);
    for (const l of layers) {
      const t = l.source === null ? undefined : textures.get(l.source);
      // Rien reçu de cette source : on voit ce qu'il y a dessous.
      if (l.opacity === 0 || (l.source !== null && !((t?.width ?? 0) > 0)))
        continue;
      placeLayer(
        l,
        t?.width ?? canvas.width,
        t?.height ?? canvas.height,
        canvas.width,
        canvas.height,
        place,
        whole,
      );
      gl.viewport(place[0], place[1], place[2], place[3]);
      bind(0, l.source, mix.ra, mix.ha);
      gl.uniform4fv(mix.ra, whole);
      if (l.opacity < 1) {
        gl.enable(gl.BLEND);
        gl.uniform1f(mix.opacity, l.opacity);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (l.opacity < 1) {
        gl.disable(gl.BLEND);
        gl.uniform1f(mix.opacity, 1);
      }
    }
  };

  /** L'image en RGB, par un canvas 2D : Safari y lit bien les plans. */
  const flatten = (image: VideoFrame): TexImageSource => {
    const { displayWidth: width, displayHeight: height } = image;
    if (flat?.canvas.width !== width || flat.canvas.height !== height)
      flat = new OffscreenCanvas(width, height).getContext("2d");
    flat?.drawImage(image, 0, 0);
    return flat?.canvas ?? image;
  };

  /** Dessine une composition dans la texture `key`, faite au premier besoin. */
  const bake = (
    mix: IProgram,
    key: string,
    layers: readonly ILayer[],
  ): string => {
    const { width, height } = canvas;
    let t = textures.get(key);
    if (t === undefined) {
      t = { tex: blank(width, height, null), width, height, rect: FLIP };
      textures.set(key, t);
    }
    target ??= gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      t.tex,
      0,
    );
    gl.clear(gl.COLOR_BUFFER_BIT);
    lay(mix, layers, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return key;
  };

  return {
    api,
    get lost() {
      return lost;
    },
    upload(id, image, width, height) {
      if (lost) return;
      let t = textures.get(id);
      if (t === undefined) {
        t = {
          tex: newTexture(),
          width: 0,
          height: 0,
          rect: new Float32Array(4),
        };
        textures.set(id, t);
      }
      if (t.width !== width || t.height !== height) {
        t.width = width;
        t.height = height;
        t.rect.set(fitRect(width, height, canvas.width, canvas.height));
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      // Une image à pixels non carrés (taille affichée ≠ celle de ses points)
      // part à la taille de ses POINTS : le dessin l'étire déjà (`rect`).
      // Envoyée à sa taille affichée, Firefox 162 la remet à l'échelle sur le
      // processeur — 25 ms par image 1080p contre 0,1 (banc `upload`,
      // 2026-12-30). La même ressource sous une autre enveloppe, fermée ici.
      let points: TexImageSource = image;
      let own: VideoFrame | null = null;
      if ("visibleRect" in image) {
        const r = image.visibleRect;
        if (
          r !== null &&
          (r.width !== image.displayWidth ||
            r.height !== image.displayHeight) &&
          // Une image TOURNÉE (`rotation`, là où il existe) garde son enveloppe.
          !("rotation" in image && image.rotation !== 0)
        )
          points = own = new VideoFrame(image, {
            displayWidth: r.width,
            displayHeight: r.height,
          });
      }
      try {
        if (
          "format" in points &&
          points.format === "I420" &&
          readsPlanes === false
        )
          points = flatten(points);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          points,
        );
      } finally {
        own?.close();
      }
    },
    has: (id) => textures.has(id),
    forget,
    define(kind, blend) {
      if (blends.has(kind)) return `nom pris : « ${kind} »`;
      if (!lost)
        try {
          programs.set(kind, link(blend));
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      blends.set(kind, blend);
      return null;
    },
    draw(d) {
      const mix = programs.get("mix");
      if (lost || mix === undefined) return;
      const { b, sceneA, sceneB } = d;
      if (b === null) {
        forget(BAKED_A);
        forget(BAKED_B);
      }
      const from =
        b !== null && sceneA.length > 0 ? bake(mix, BAKED_A, sceneA) : d.a;
      const to = sceneB.length > 0 ? bake(mix, BAKED_B, sceneB) : b;
      const u = b === null ? mix : (programs.get(d.kind) ?? mix);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(u.program);
      bind(0, from, u.ra, u.ha);
      bind(1, to, u.rb, u.hb);
      gl.uniform1f(u.p, b === null ? 0 : d.position);
      gl.uniform1f(u.black, d.black);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (b === null) lay(mix, sceneA, d.black);
      lay(mix, d.layers, d.black);
    },
    destroy() {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      if (!lost) {
        for (const t of textures.values()) gl.deleteTexture(t.tex);
        // `null` (jamais créé) : sans effet (WebGL §5.14).
        gl.deleteTexture(black);
        gl.deleteBuffer(quad);
        gl.deleteFramebuffer(target);
        for (const u of programs.values()) gl.deleteProgram(u.program);
        // Rendu tout de suite, pas au ramasse-miettes : Chrome 159 garde
        // QUATRE contextes par Worker et perd le plus ancien — l'antenne,
        // après quatre écrans PRÊT branchés (mesuré le 2027-01-01). Un canvas
        // de la PAGE garde le sien : rebranché, il le retrouverait perdu.
        if (!("style" in canvas))
          gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
      // Plus rien ne s'envoie ni ne se dessine.
      lost = true;
    },
  };
}
