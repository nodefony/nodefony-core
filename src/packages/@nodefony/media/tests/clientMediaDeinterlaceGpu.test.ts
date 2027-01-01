/**
 * Le SHADER du désentrelaceur, exécuté pour de bon : un Chrome sans écran
 * compile le module, reçoit des images synthétiques, dessine, et les pixels
 * relus (`readPixels`) sont comparés ICI, sous Node, à l'étalon en entiers
 * `bwdifReference` — lui-même prouvé identique à ffmpeg au bit près.
 *
 * `clientMediaDeinterlace.test.ts` éprouve les fonctions pures ; ce fichier
 * éprouve ce que l'utilisateur voit.
 *
 * CHROME — cherché par `headlessChrome.ts` (`NF_CHROME` pour imposer un
 * exécutable, `NF_CHROME_ARGS` pour des drapeaux). Absent : la suite est
 * SAUTÉE, et le dit dans son nom — jamais verte à tort. `NF_CHROME_REQUIRED=1`
 * (intégration continue) transforme cette absence en échec.
 *
 * TOLÉRANCE — une seule règle, {@link ROUNDING_SLACK} : chaque octet rendu doit
 * être UN ARRONDI de la valeur exacte attendue, à 0,1 niveau près.
 * - Là où la valeur attendue est entière (bwdif, bob, sans recomposition de la
 *   chrominance), la règle impose l'ÉGALITÉ : le shader calcule sur des
 *   entiers qu'un flottant 32 bits porte exactement (le plus grand
 *   intermédiaire, 5570 × 510 + 1016 × 1020 ≈ 3,9 millions, tient sous 2²⁴),
 *   `floor` y vaut le `>>` du C. Tout écart y est un défaut.
 * - Là où elle ne l'est pas — `blend` (quarts de niveau) et la recomposition
 *   luminance/chrominance (coefficients 0,299 · 0,587 · 0,114, division) — la
 *   valeur exacte tombe entre deux niveaux et c'est le GPU qui l'arrondit en
 *   l'écrivant dans le tampon 8 bits. Cette conversion n'est pas un arrondi
 *   parfait : Direct3D l'admet à 0,6 niveau de la valeur exacte au lieu de 0,5
 *   (`D3D11_FLOAT32_TO_INTEGER_TOLERANCE_IN_ULP`), d'où le 0,1. Mesuré : à
 *   x,5 pile (`blend`) le GPU rend l'un ou l'autre voisin ; sur la
 *   recomposition, moins de 0,07 % des octets sont l'autre voisin d'une
 *   valeur à 0,007 au plus du milieu (Intel UHD 630, Metal ; aucun sous
 *   SwiftShader). L'écart ne dépasse donc jamais 1 niveau, et seulement
 *   autour de ces valeurs médianes ; un calcul faux en sort largement (poids
 *   de `blend` à 0,26 au lieu de ¼ : jusqu'à 5 niveaux).
 *
 * LE TEST MORD — dix shaders faussés exprès ({@link MUTANTS}) passent par la
 * même comparaison, qui doit les voir. Le module est empaqueté pour la page par
 * rolldown (dépendance déclarée du projet), tel quel ou faussé au passage :
 * `deinterlace.ts` n'est jamais modifié.
 *
 * `NF_GPU_REPORT=1` affiche les écarts mesurés par famille de cas.
 */
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bwdifReference,
  keptParity,
  lumaCoefficients,
  type IDeinterlaceOptions,
  type IDeinterlaceStatus,
  type TDeinterlaceAlgorithm,
  type TFieldOrder,
} from "../src/web/video/deinterlace";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { LIFE_MS } from "./patience";

// Ce banc juge des OCTETS (la sortie du shader contre l'étalon) et des comptes
// d'événements, jamais une durée : ses « vidéos » sont des canvas dont
// l'horloge est fabriquée, ses attentes des comptes de rafraîchissements. Le
// délai de vitest n'y est donc qu'une borne de vie (`patience.ts`) — à 5 s
// par test (un test « mutant » empaquette la lib par rolldown avant de
// dessiner) et 30 s pour lancer Chrome, il rougissait sous charge.
vi.setConfig({ testTimeout: LIFE_MS });

type TLib = typeof import("../src/web/video/deinterlace");

/** Excès toléré sur l'arrondi idéal (niveaux) : cf l'en-tête, « TOLÉRANCE ». */
const ROUNDING_SLACK = 0.1;
/**
 * Part maximale d'octets qui ne sont pas l'arrondi au plus proche : 0,5 %,
 * sept fois la part mesurée (0,07 %). Au-delà, ce n'est plus la conversion du GPU.
 */
const OFF_SHARE = 0.005;

// ───────────────────────── Images synthétiques ─────────────────────────

type TPattern = "bord" | "lignes" | "rampes" | "bruit" | "frémissement";
const PATTERNS: readonly TPattern[] = [
  "bord",
  "lignes",
  "rampes",
  "bruit",
  "frémissement",
];

/** Bruit déterministe 0..255 : même (x, y, t, canal), même valeur, sur toute machine. */
function hash(x: number, y: number, t: number, c: number): number {
  let h =
    Math.imul(x + 1, 73856093) ^
    Math.imul(y + 1, 19349663) ^
    Math.imul(t + 1, 83492791) ^
    Math.imul(c + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) & 255;
}

/**
 * Un échantillon du motif à l'image `t`. Chaque motif vise une branche de bwdif :
 * - `bord` : une barre claire qui avance de 3 pixels PAR TRAME (les lignes
 *   paires et impaires d'une même image ne sont pas au même instant) — le
 *   peigne de l'entrelacement, et l'ordre des trames ;
 * - `lignes` : lignes alternées 16/235 ; moitié gauche fixe (tissage pur,
 *   `diff = 0`), moitié droite dont la polarité s'inverse à chaque image ;
 * - `rampes` : dégradés horizontal et vertical, fixes en haut, glissants en bas ;
 * - `bruit` : trois images indépendantes — toutes les branches, filtres
 *   haute et basse fréquence, écrêtage ;
 * - `frémissement` : un fond fixe et de petits écarts (±3) d'une image à
 *   l'autre — le bornage `d ± diff` avec un `diff` petit.
 */
function sample(
  pattern: TPattern,
  x: number,
  y: number,
  t: number,
  c: number,
  w: number,
  h: number,
): number {
  switch (pattern) {
    case "bord": {
      const start = (2 + 3 * (2 * t + (y & 1))) % w;
      const inside = x >= start && x < start + 5;
      if (inside) return c === 0 ? 235 : c === 1 ? 180 : 60;
      return c === 0 ? 16 + 4 * (x % 8) : c === 1 ? 40 : 90 + y;
    }
    case "lignes": {
      const flip = x >= w / 2 && (t & 1) === 1 ? 1 : 0;
      const base = ((y + flip) & 1) === 1 ? 235 : 16;
      return c === 0 ? base : c === 1 ? 255 - base : base >> 1;
    }
    case "rampes": {
      if (c === 0) return Math.round((x * 255) / (w - 1));
      if (c === 1) return Math.round((y * 255) / (h - 1));
      return (x * 7 + y * 5 + (y >= h / 2 ? t * 9 : 0)) & 255;
    }
    case "bruit":
      return hash(x, y, t, c);
    case "frémissement": {
      const base = hash(x, y, 0, c);
      if (x % 3 === 0 || hash(x, y, t + 7, c) % 3 === 0) return base;
      const moved = base + (hash(x, y, t + 11, c) % 7) - 3;
      return Math.min(255, Math.max(0, moved));
    }
    default:
      return pattern satisfies never;
  }
}

/** L'image `t` du motif, en RGBA opaque, ligne 0 en haut. */
function frame(pattern: TPattern, t: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++)
        out[i + c] = sample(pattern, x, y, t, c, w, h);
      out[i + 3] = 255;
    }
  return out;
}

/** La même image en gris (R = V = B) : sa chrominance est nulle. */
function gray(rgba: Uint8Array): Uint8Array {
  const out = Uint8Array.from(rgba);
  for (let i = 0; i < out.length; i += 4) out.fill(out[i] ?? 0, i, i + 3);
  return out;
}

/** Largeur et hauteur d'une image d'essai. */
type TSize = readonly [number, number];

const frames3 = (
  pattern: TPattern,
  [w, h]: TSize,
): [Uint8Array, Uint8Array, Uint8Array] => [
  frame(pattern, 0, w, h),
  frame(pattern, 1, w, h),
  frame(pattern, 2, w, h),
];

/** 32 × 32 : 24 lignes de cœur (filtres complets) et 8 de bord. */
const FULL: TSize = [32, 32];
/** Taille impaire, ni carrée ni puissance de deux : les miroirs de bord, `u_inv` en WebGL 1. */
const ODD: TSize = [17, 13];
/**
 * 8 lignes : 4 rangées de chrominance. À cette hauteur, TOUTES les rangées de
 * `bwdifReference` passent par `filter_edge` sans contrôle spatial — la
 * variante courte que le shader applique à la chrominance. L'étalon sert donc
 * tel quel de référence pour la chrominance, sans la réécrire ici.
 */
const SHORT: TSize = [24, 8];

// ───────────────────────────── Valeurs attendues ─────────────────────────────

interface IDraw {
  algorithm: TDeinterlaceAlgorithm;
  age: 0 | 1;
  second: boolean;
  order: TFieldOrder;
  chroma: boolean;
}

/** Les rangées paires de l'image (2j) : ce que le shader lit comme chrominance. */
function evenRows(rgba: Uint8Array, w: number, h: number): Uint8Array {
  const n = h >> 1;
  const out = new Uint8Array(w * n * 4);
  for (let j = 0; j < n; j++)
    out.set(rgba.subarray(2 * j * w * 4, (2 * j + 1) * w * 4), j * w * 4);
  return out;
}

/**
 * `bob`, par sa définition : les lignes de la trame gardée sont recopiées ;
 * une ligne manquante est interpolée dans la trame, sur ses 4 voisines
 * (2 × 5077 − 2 × 981 = 8192 : gain 1), ou sur 2 (`short` : moyenne).
 * Aux bords, la voisine absente est remplacée par celle d'en face.
 *
 * Rendu NON BORNÉ : le filtre à 4 lignes dépasse (coefficients négatifs), et
 * une valeur peut sortir de 0..255. La sortie affichée est bornée ; la
 * luminance qu'on en tire pour la recomposer avec la chrominance ne l'est pas
 * (cf {@link expectedOutput}).
 */
function bobDefinition(
  cur: Uint8Array,
  w: number,
  h: number,
  keep: 0 | 1,
  short: boolean,
): Int16Array {
  const out = Int16Array.from(cur);
  const stride = w * 4;
  for (let y = 0; y < h; y++) {
    if ((y & 1) === keep) continue;
    const up = y > 0 ? y - 1 : y + 1;
    const down = y + 1 < h ? y + 1 : y - 1;
    const up3 = y > 2 ? y - 3 : y + 1;
    const down3 = y + 3 < h ? y + 3 : y - 1;
    for (let i = 0; i < stride; i++) {
      const near = (cur[up * stride + i] ?? 0) + (cur[down * stride + i] ?? 0);
      const far = (cur[up3 * stride + i] ?? 0) + (cur[down3 * stride + i] ?? 0);
      out[y * stride + i] = short
        ? Math.floor(near / 2)
        : Math.floor((5077 * near - 981 * far) / 8192);
    }
  }
  return out;
}

/** `blend`, par sa définition : ½ de la ligne, ¼ de chacune de ses voisines (bords répétés). */
function blendDefinition(cur: Uint8Array, w: number, h: number): Float64Array {
  const out = new Float64Array(cur.length);
  const stride = w * 4;
  for (let y = 0; y < h; y++) {
    const up = Math.max(y - 1, 0);
    const down = Math.min(y + 1, h - 1);
    for (let i = 0; i < stride; i++)
      out[y * stride + i] =
        (cur[y * stride + i] ?? 0) / 2 +
        ((cur[up * stride + i] ?? 0) + (cur[down * stride + i] ?? 0)) / 4;
  }
  return out;
}

/**
 * La sortie attendue d'un dessin, en valeurs EXACTES (non arrondies).
 *
 * Avec `chroma`, le désentrelaceur traite à part la chrominance, que le 4:2:0
 * entrelacé range une rangée sur deux dans l'autre trame : la luminance vient
 * du filtre appliqué aux lignes, la chrominance du filtre appliqué aux
 * rangées (2j), et les deux sont recomposées en RVB.
 *
 * La luminance est celle des lignes filtrées AVANT bornage à 0..255 : le
 * filtre dans la trame est linéaire, la luminance du RVB filtré est donc le
 * filtre de la luminance — ce que ffmpeg calcule sur le plan Y. La borner sur
 * chaque canal R, V, B d'abord la fausserait ; et le 0..255 du plan Y d'un
 * flux en gamme réduite (16..235) tombe hors du 0..255 RVB. Seule la sortie
 * finale est bornée.
 *
 * @param prev - l'image d'avant, ou `null` s'il n'y en a pas (bwdif retombe alors sur `bob`)
 * @param next - l'image d'après ; `cur` elle-même en mode sans attente
 */
function expectedOutput(
  draw: Omit<IDraw, "age">,
  prev: Uint8Array | null,
  cur: Uint8Array,
  next: Uint8Array,
  w: number,
  h: number,
): Float64Array {
  if (draw.algorithm === "blend") return blendDefinition(cur, w, h);
  const keep = keptParity(draw.order, draw.second);
  const bob = draw.algorithm === "bob" || prev === null;
  const lines = bob
    ? bobDefinition(cur, w, h, keep, false)
    : bwdifReference(prev, cur, next, w, h, 4, keep, draw.second);
  const clamp = (v: number) => Math.min(255, Math.max(0, v));
  const out = Float64Array.from(lines, clamp);
  if (!draw.chroma) return out;

  const n = h >> 1;
  const curRows = evenRows(cur, w, h);
  let rows: Uint8Array | Int16Array;
  if (bob) rows = bobDefinition(curRows, w, n, keep, true);
  else {
    if (h % 2 !== 0 || n > 4)
      throw new Error(
        "chrominance bwdif : l'étalon ne vaut que jusqu'à 8 lignes",
      );
    // `bwdifReference` reconnaît le mode sans attente à `next === cur` : garder l'identité.
    const nextRows = next === cur ? curRows : evenRows(next, w, h);
    rows = bwdifReference(
      evenRows(prev, w, h),
      curRows,
      nextRows,
      w,
      n,
      4,
      keep,
      draw.second,
    );
  }
  const [kr, kg, kb] = lumaCoefficients(h);
  for (let y = 0; y < h; y++) {
    const j = y >> 1;
    const lineKept = (y & 1) === keep;
    const rowKept = (j & 1) === keep;
    // Ligne et rangée de la trame gardée : la source, telle quelle.
    if (lineKept && rowKept) continue;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const from = rowKept ? cur : rows;
      const at = rowKept ? i : (j * w + x) * 4;
      const cr = from[at] ?? 0;
      const cg = from[at + 1] ?? 0;
      const cb = from[at + 2] ?? 0;
      const luma =
        kr * (lines[i] ?? 0) +
        kg * (lines[i + 1] ?? 0) +
        kb * (lines[i + 2] ?? 0);
      const chromaLuma = kr * cr + kg * cg + kb * cb;
      const r = luma + cr - chromaLuma;
      const b = luma + cb - chromaLuma;
      out[i] = clamp(r);
      out[i + 1] = clamp((luma - kr * r - kb * b) / kg);
      out[i + 2] = clamp(b);
    }
  }
  return out;
}

// ─────────────────────────────── Mesure ───────────────────────────────

interface IDeviation {
  /** Octets comparés. */
  samples: number;
  /** Octets qui ne sont PAS un arrondi au plus proche de la valeur attendue (à x,5 : les deux voisins en sont). */
  off: number;
  /** Plus grand écart à l'arrondi au plus proche, demi supérieur (niveaux). */
  max: number;
  /** Plus grand excès sur un arrondi légitime : `|rendu − exact| − 0,5` (≤ 0 : tout est un arrondi). */
  slack: number;
}

function deviation(got: Uint8Array, want: Float64Array): IDeviation {
  expect(got.length).toBe(want.length);
  let off = 0;
  let max = 0;
  let slack = -0.5;
  for (let i = 0; i < want.length; i++) {
    const g = got[i] ?? 0;
    const v = want[i] ?? 0;
    const d = Math.abs(g - Math.round(v));
    const excess = Math.abs(g - v) - 0.5;
    if (excess > 0) off++;
    if (d > max) max = d;
    slack = Math.max(slack, excess);
  }
  return { samples: want.length, off, max, slack };
}

/**
 * La règle de l'en-tête, appliquée à une mesure : `null` si elle est tenue,
 * sinon ce qui la viole. `exact` : la valeur attendue est entière, l'égalité
 * est exigée. La MÊME fonction juge le shader et les shaders faussés exprès
 * (« le test mord ») : ce qui laisse passer l'un laisserait passer les autres.
 */
function verdict(d: IDeviation, exact: boolean): string | null {
  if (exact)
    return d.off === 0 && d.max === 0
      ? null
      : `${d.off} octet(s) sur ${d.samples} diffèrent de l'étalon, jusqu'à ${d.max} niveau(x)`;
  if (d.max > 1) return `écart de ${d.max} niveaux`;
  if (d.slack > ROUNDING_SLACK)
    return `à ${(d.slack + 0.5).toFixed(3)} niveau de la valeur exacte (toléré : ${0.5 + ROUNDING_SLACK})`;
  if (d.off / d.samples > OFF_SHARE)
    return `${d.off} octet(s) sur ${d.samples} ne sont pas l'arrondi au plus proche`;
  return null;
}

/** Écarts cumulés par famille de cas, pour le rapport (`NF_GPU_REPORT=1`). */
const measures = new Map<string, IDeviation>();
function record(group: string, d: IDeviation): IDeviation {
  const sum = measures.get(group) ?? {
    samples: 0,
    off: 0,
    max: 0,
    slack: -0.5,
  };
  measures.set(group, {
    samples: sum.samples + d.samples,
    off: sum.off + d.off,
    max: Math.max(sum.max, d.max),
    slack: Math.max(sum.slack, d.slack),
  });
  return d;
}

/** Nombre d'octets qui diffèrent entre deux sorties. */
function differing(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

// ───────────────────────── Shaders faussés exprès ─────────────────────────

interface IMutant {
  name: string;
  /** Le texte de `deinterlace.ts` à remplacer (une fois), et son remplaçant. */
  from: string;
  to: string;
  /** Le défaut ne touche que le dialecte WebGL 1. */
  webgl1?: boolean;
}

/**
 * Un défaut par ligne, du genre qu'une retouche du shader peut introduire :
 * le module est recompilé avec le texte remplacé (le fichier n'est pas touché)
 * et la batterie de comparaison DOIT le voir. Si une ligne visée change dans
 * `deinterlace.ts`, le mutant ne s'applique plus et son test échoue en le disant.
 */
const MUTANTS: readonly IMutant[] = [
  {
    name: "coefficient spatial 5077 → 5076",
    from: "sp: [5077, 981]",
    to: "sp: [5076, 981]",
  },
  {
    name: "coefficient basse fréquence 213 → 214",
    from: "lf: [4309, 213]",
    to: "lf: [4309, 214]",
  },
  {
    name: "coefficient haute fréquence 1016 → 1015",
    from: "hf: [5570, 3801, 1016]",
    to: "hf: [5570, 3801, 1015]",
  },
  {
    name: "ordre des trames inversé",
    from: "return tff === second ? 1 : 0;",
    to: "return tff === second ? 0 : 1;",
  },
  {
    name: "voisine temporelle de la 2e trame prise du mauvais côté",
    from: "gl.uniform1i(uP2 ?? null, second ? 1 : 0);",
    to: "gl.uniform1i(uP2 ?? null, second ? 0 : 1);",
  },
  {
    name: "terme sans image suivante oublié",
    from: "if (u_causal > 0.5) diff",
    to: "if (u_causal > 1.5) diff",
  },
  {
    name: "tissage (rien ne bouge) oublié",
    from: "vec3 still = vec3(equal(diff, vec3(0.0)));",
    to: "vec3 still = vec3(0.0);",
  },
  {
    name: "parité des rangées de chrominance inversée",
    from: "u_chroma < 0.5 || mod(j, 2.0) == u_keep",
    to: "u_chroma < 0.5 || mod(j, 2.0) != u_keep",
  },
  {
    name: "poids de blend ¼ → 0,26",
    from: "min(y + 1.0, h - 1.0))) * 0.25;",
    to: "min(y + 1.0, h - 1.0))) * 0.26;",
  },
  {
    name: "WebGL 1 : lecture décalée d'une ligne",
    from: "(vec2(x, y) + 0.5) * u_inv",
    to: "(vec2(x, y + 1.0) + 0.5) * u_inv",
    webgl1: true,
  },
];
/** Rejoue TOUTE la suite contre un shader faussé (`NF_GPU_MUTANT=<nom>`) : elle doit rougir. */
const MUTANT_ENV = "NF_GPU_MUTANT";

// ───────────────────── Code exécuté DANS la page ─────────────────────
//
// Ces fonctions sont envoyées à Chrome par leur TEXTE (`toString`) : elles ne
// doivent rien référencer d'extérieur à elles-mêmes — ni import, ni constante
// du module —, seulement leur argument et les globales du navigateur. La lib
// y est la globale `NodefonyDeinterlace` (le module, empaqueté par rolldown).

interface IRenderJob {
  /** Nom de la globale qui porte le module (la lib, ou un mutant). */
  lib: string;
  /** Garder contexte et rendu pour l'appel suivant ; sinon les rendre. */
  keep: boolean;
  webgl1: boolean;
  width: number;
  height: number;
  /** Images RGBA en base64, poussées dans l'ordre avant les dessins. */
  frames: string[];
  draws: IDraw[];
}

interface IRenderResult {
  api: string;
  gpu: string;
  depth: number;
  uploadErrors: string[];
  /** Code d'erreur WebGL après tous les dessins (0 : aucun). */
  glError: number;
  /** Une sortie RGBA par dessin, ligne 0 en haut, en base64. */
  outputs: string[];
}

function pageRender(job: IRenderJob): IRenderResult {
  const lib = (globalThis as unknown as Record<string, TLib>)[job.lib];
  if (lib === undefined) throw new Error(`${job.lib} n'est pas chargé`);
  const decode = (b64: string) => {
    const s = atob(b64);
    const a = new Uint8ClampedArray(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  };
  const encode = (bytes: Uint8Array) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x2000)
      s += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
    return btoa(s);
  };
  const { width: w, height: h } = job;
  // Un contexte et un rendu par API, gardés d'un appel à l'autre : compiler
  // les shaders coûte plus que tous les dessins d'un cas. `resize` oublie les
  // images du cas précédent.
  interface ISlot {
    canvas: HTMLCanvasElement;
    gl: WebGLRenderingContext | WebGL2RenderingContext;
    renderer: NonNullable<ReturnType<TLib["createRenderer"]>>;
  }
  const slots = ((
    globalThis as unknown as { deinterlaceSlots?: Record<string, ISlot> }
  ).deinterlaceSlots ??= {});
  const name = `${job.lib}/${job.webgl1 ? "webgl1" : "webgl2"}`;
  let slot = job.keep ? slots[name] : undefined;
  if (slot === undefined || slot.gl.isContextLost()) {
    const fresh = document.createElement("canvas");
    const attributes: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
    };
    const context = job.webgl1
      ? fresh.getContext("webgl", attributes)
      : fresh.getContext("webgl2", attributes);
    if (context === null)
      throw new Error("Chrome n'a pas donné de contexte WebGL");
    const created = lib.createRenderer(context, !job.webgl1);
    if (created === null) throw new Error("le shader ne compile pas");
    slot = { canvas: fresh, gl: context, renderer: created };
    if (job.keep) slots[name] = slot;
  }
  const { canvas, gl, renderer } = slot;
  canvas.width = w;
  canvas.height = h;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const gpu = String(
    info === null
      ? gl.getParameter(gl.RENDERER)
      : gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
  );
  renderer.resize(w, h);
  const uploadErrors: string[] = [];
  for (const f of job.frames) {
    const error = renderer.upload(new ImageData(decode(f), w, h), true);
    if (error !== null) uploadErrors.push(error);
    renderer.commit();
  }
  const depth = renderer.depth;
  const stride = w * 4;
  const pixels = new Uint8Array(stride * h);
  const upright = new Uint8Array(stride * h);
  const outputs = job.draws.map((d) => {
    renderer.draw(d.algorithm, d.age, d.second, d.order, d.chroma);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    // `readPixels` rend la ligne du BAS d'abord.
    for (let y = 0; y < h; y++)
      upright.set(
        pixels.subarray((h - 1 - y) * stride, (h - y) * stride),
        y * stride,
      );
    return encode(upright);
  });
  const glError = gl.getError();
  if (!job.keep) {
    // Chrome ne garde que 16 contextes WebGL en vie : rendre celui-ci tout de suite.
    renderer.dispose();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return { api: renderer.api, gpu, depth, uploadErrors, glError, outputs };
}

interface IProbeJob {
  webgl1: boolean;
  width: number;
  height: number;
  base: string;
  oddChanged: string;
  evenChanged: string;
  black: string;
}

interface IProbeResult {
  measured: readonly [number, number] | null;
  first: boolean;
  same: readonly [number, number, number];
  odd: readonly [number, number, number];
  even: readonly [number, number, number];
  lit: boolean;
  dark: boolean;
  signatures: number[];
}

/** Ce qui entoure le dessin : taille mesurée, comparaison d'images, empreinte, « allumé ». */
function pageProbe(job: IProbeJob): IProbeResult {
  const lib = (globalThis as unknown as { NodefonyDeinterlace: TLib })
    .NodefonyDeinterlace;
  const { width: w, height: h } = job;
  const image = (b64: string) => {
    const s = atob(b64);
    const a = new Uint8ClampedArray(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return new ImageData(a, w, h);
  };
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const gl = job.webgl1
    ? canvas.getContext("webgl", { preserveDrawingBuffer: true })
    : canvas.getContext("webgl2", { preserveDrawingBuffer: true });
  if (gl === null) throw new Error("Chrome n'a pas donné de contexte WebGL");
  const renderer = lib.createRenderer(gl, !job.webgl1);
  if (renderer === null) throw new Error("le shader ne compile pas");
  renderer.resize(w, h);
  renderer.upload(image(job.base), true);
  const measured = renderer.measure();
  const first = renderer.differs();
  renderer.commit();
  renderer.upload(image(job.base), true);
  const same = renderer.compare();
  renderer.upload(image(job.oddChanged), true);
  const odd = renderer.compare();
  renderer.upload(image(job.evenChanged), true);
  const even = renderer.compare();
  const signatures: number[] = [];
  renderer.draw("bob", 0, false, "tff", false);
  signatures.push(renderer.signature());
  const lit = renderer.lit();
  renderer.draw("bob", 0, false, "tff", false);
  signatures.push(renderer.signature());
  renderer.draw("bob", 0, true, "tff", false);
  signatures.push(renderer.signature());
  renderer.upload(image(job.black), true);
  renderer.commit();
  renderer.draw("bob", 0, false, "tff", false);
  const dark = !renderer.lit();
  renderer.dispose();
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return { measured, first, same, odd, even, lit, dark, signatures };
}

interface IContextResult {
  refused: boolean;
  defaultApi: string | null;
  forcedApi: string | null;
}

/** `deinterlace` face à un canvas sans WebGL, et le choix du contexte. */
function pageContext(): IContextResult {
  const lib = (globalThis as unknown as { NodefonyDeinterlace: TLib })
    .NodefonyDeinterlace;
  const video = document.createElement("video");
  // Un canvas déjà engagé en 2D ne donnera jamais de contexte WebGL.
  const taken = document.createElement("canvas");
  taken.getContext("2d");
  const refused = lib.deinterlace(video, taken) === null;
  const api = (options: { webgl1?: boolean }) => {
    const canvas = document.createElement("canvas");
    const handle = lib.deinterlace(video, canvas, options);
    const name = handle?.status().api ?? null;
    handle?.stop();
    const gl =
      options.webgl1 === true
        ? canvas.getContext("webgl")
        : canvas.getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  };
  return { refused, defaultApi: api({}), forcedApi: api({ webgl1: true }) };
}

interface IStallJob {
  /** Niveau de gris de l'image, fixe. */
  level: number;
  /** Le navigateur sait-il annoncer ses images (`requestVideoFrameCallback`) ? Ici il n'annonce jamais rien. */
  announces: boolean;
  /** Avance de l'horloge de la « vidéo » à chaque rafraîchissement (s). */
  step: number;
  ticks: number;
}

interface IStallResult {
  failures: string[];
  status: IDeinterlaceStatus;
  played: number;
}

/**
 * Le pilote face à une vidéo dont l'horloge avance mais dont l'image ne
 * change pas. La « vidéo » est un canvas (une source que WebGL accepte) qui
 * porte les propriétés lues par le pilote ; son horloge avance de `step` à
 * chaque lecture — une par rafraîchissement —, donc sans dépendre du temps réel.
 */
async function pageStall(job: IStallJob): Promise<IStallResult> {
  const lib = (globalThis as unknown as { NodefonyDeinterlace: TLib })
    .NodefonyDeinterlace;
  const source = document.createElement("canvas");
  source.width = 16;
  source.height = 16;
  const ctx = source.getContext("2d");
  if (ctx === null) throw new Error("pas de contexte 2D");
  ctx.fillStyle = `rgb(${job.level}, ${job.level}, ${job.level})`;
  ctx.fillRect(0, 0, 16, 16);
  let time = 0;
  Object.defineProperties(source, {
    videoWidth: { value: 16 },
    videoHeight: { value: 16 },
    readyState: { value: 4 },
    paused: { value: false },
    playbackRate: { value: 1 },
    currentTime: {
      get: () => {
        time += job.step;
        return time;
      },
    },
    cancelVideoFrameCallback: { value: () => undefined },
  });
  if (job.announces)
    Object.defineProperty(source, "requestVideoFrameCallback", {
      value: () => 1,
    });
  const failures: string[] = [];
  const target = document.createElement("canvas");
  const handle = lib.deinterlace(
    source as unknown as HTMLVideoElement,
    target,
    { adaptive: false, onFailure: (why) => failures.push(why) },
  );
  if (handle === null) throw new Error("pas de WebGL");
  for (let i = 0; i < job.ticks; i++)
    await new Promise((resolve) => requestAnimationFrame(resolve));
  const status = handle.status();
  handle.stop();
  // Chrome ne garde que 16 contextes WebGL en vie : rendre celui-ci tout de suite.
  target
    .getContext("webgl2")
    ?.getExtension("WEBGL_lose_context")
    ?.loseContext();
  return { failures, status, played: time };
}

/**
 * Un zap sur la même vidéo : la taille ANNONCÉE ne change pas (Chrome annonce
 * 1920 × 1080 pour une HD carrée comme pour une HD anamorphique 1440 × 1080),
 * l'image LIVRÉE, si. La « vidéo » annonce 32 × 16 ; l'image passe de 32 à
 * 24 texels de large au zap, signalé comme par le navigateur (`emptied`).
 *
 * @returns la largeur du canvas avant le zap, puis après
 */
async function pageZapSize(job: {
  ticks: number;
  /** Ce que la source livre avant la vraie image, au départ : rien, ou l'image d'avant. */
  first: "good" | "empty";
}): Promise<number[]> {
  const { ticks } = job;
  const lib = (globalThis as unknown as { NodefonyDeinterlace: TLib })
    .NodefonyDeinterlace;
  const source = document.createElement("canvas");
  const paint = (w: number) => {
    source.width = w;
    source.height = 16;
    const ctx = source.getContext("2d");
    if (ctx === null) throw new Error("pas de contexte 2D");
    ctx.fillStyle = "rgb(128, 128, 128)";
    ctx.fillRect(0, 0, w, 16);
  };
  if (job.first === "good") paint(32);
  else {
    // Une image vide (transparente) : WebGL n'y lit rien, sa taille est inconnue.
    source.width = 24;
    source.height = 16;
  }
  let time = 0;
  Object.defineProperties(source, {
    videoWidth: { value: 32 },
    videoHeight: { value: 16 },
    readyState: { value: 4 },
    paused: { value: false },
    playbackRate: { value: 1 },
    currentTime: {
      get: () => {
        time += 0.04;
        return time;
      },
    },
    cancelVideoFrameCallback: { value: () => undefined },
  });
  const target = document.createElement("canvas");
  const handle = lib.deinterlace(
    source as unknown as HTMLVideoElement,
    target,
    { adaptive: false },
  );
  if (handle === null) throw new Error("pas de WebGL");
  const wait = async () => {
    for (let i = 0; i < ticks; i++)
      await new Promise((resolve) => requestAnimationFrame(resolve));
  };
  await wait();
  if (job.first === "empty") {
    paint(24);
    await wait();
  }
  const widths = [target.width];
  if (job.first === "good") {
    // Le zap est annoncé, mais l'ancienne image est encore livrée un moment.
    source.dispatchEvent(new Event("emptied"));
    for (let i = 0; i < 2; i++)
      await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  paint(24);
  await wait();
  widths.push(target.width);
  handle.stop();
  target
    .getContext("webgl2")
    ?.getExtension("WEBGL_lose_context")
    ?.loseContext();
  return widths;
}

interface IPipelineJob {
  width: number;
  height: number;
  frames: string[];
  options: IDeinterlaceOptions;
}

interface IPipelineResult {
  /** Une sortie par dessin du pilote, dans l'ordre. */
  outputs: string[];
  status: IDeinterlaceStatus;
}

/**
 * Le pilote entier (`deinterlace`) sur des images connues : la « vidéo » est
 * un canvas 2D où l'on pose une image, puis qu'on ANNONCE comme le ferait
 * `requestVideoFrameCallback`. Chaque sortie dessinée est relue dans le même
 * rafraîchissement (le tampon n'est pas conservé au-delà).
 */
async function pagePipeline(job: IPipelineJob): Promise<IPipelineResult> {
  const lib = (globalThis as unknown as { NodefonyDeinterlace: TLib })
    .NodefonyDeinterlace;
  const { width: w, height: h } = job;
  const source = document.createElement("canvas");
  source.width = w;
  source.height = h;
  const ctx = source.getContext("2d");
  if (ctx === null) throw new Error("pas de contexte 2D");
  let announce: VideoFrameRequestCallback | null = null;
  let time = 0;
  Object.defineProperties(source, {
    videoWidth: { value: w },
    videoHeight: { value: h },
    readyState: { value: 4 },
    paused: { value: false },
    playbackRate: { value: 1 },
    currentTime: { get: () => time },
    requestVideoFrameCallback: {
      value: (callback: VideoFrameRequestCallback) => {
        announce = callback;
        return 1;
      },
    },
    cancelVideoFrameCallback: { value: () => undefined },
  });
  const show = (index: number) => {
    const s = atob(job.frames[index] ?? "");
    const a = new Uint8ClampedArray(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    ctx.putImageData(new ImageData(a, w, h), 0, 0);
    time = 0.01 + index * 0.04;
    const callback = announce as VideoFrameRequestCallback | null;
    announce = null;
    callback?.(performance.now(), {
      presentedFrames: index + 1,
      mediaTime: index * 0.04,
    } as VideoFrameCallbackMetadata);
  };
  const canvas = document.createElement("canvas");
  const handle = lib.deinterlace(
    source as unknown as HTMLVideoElement,
    canvas,
    job.options,
  );
  if (handle === null) throw new Error("pas de WebGL");
  // Le contexte déjà créé par le pilote : même objet, quels que soient les attributs.
  const gl =
    job.options.webgl1 === true
      ? canvas.getContext("webgl")
      : canvas.getContext("webgl2");
  if (gl === null) throw new Error("contexte du pilote introuvable");
  const outputs: string[] = [];
  const read = () => {
    const stride = canvas.width * 4;
    const rows = canvas.height;
    const pixels = new Uint8Array(stride * rows);
    gl.readPixels(0, 0, canvas.width, rows, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let s = "";
    for (let y = rows - 1; y >= 0; y--)
      s += String.fromCharCode(
        ...pixels.subarray(y * stride, (y + 1) * stride),
      );
    outputs.push(btoa(s));
  };
  show(0);
  let shown = 1;
  let fields = 0;
  // Enregistré APRÈS le rappel du pilote : à chaque rafraîchissement, il passe
  // juste derrière lui, avant que le navigateur ne compose l'image.
  for (let tick = 0; tick < 120; tick++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const status = handle.status();
    if (status.fields !== fields) {
      fields = status.fields;
      read();
    }
    if (outputs.length > job.frames.length) break;
    if (shown < job.frames.length && status.frames === shown) show(shown++);
  }
  const status = handle.status();
  handle.stop();
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return { outputs, status };
}

/** Ce que le pilote a fait pendant une fenêtre de mesure. */
interface IDriverCost {
  /** Images montrées par la source pendant la fenêtre. */
  shown: number;
  uploads: number;
  reads: number;
  /** Tours de boucle demandés (`requestAnimationFrame`) par le pilote. */
  ticks: number;
  before: IDeinterlaceStatus;
  after: IDeinterlaceStatus;
}

/**
 * Ce que COÛTE le pilote, en appels (jamais en temps) : envois au GPU,
 * relectures synchrones, tours de boucle.
 * - `hidden` : demi-images, page cachée 300 ms pendant que 500 images passent ;
 * - `zap` : demi-images dont le rappel manque une sur trois, puis `emptied` et
 *   une source à 25 images/s saine ;
 * - `zapSilent` : la même, mais la nouvelle source manque aussi des images ;
 * - `pause` : vidéo en pause, puis déplacement en pause et reprise.
 */
async function pageCost(
  scenario: "hidden" | "zap" | "zapSilent" | "pause",
): Promise<IDriverCost> {
  const lib = (globalThis as unknown as { NodefonyDeinterlace: TLib })
    .NodefonyDeinterlace;
  const source = document.createElement("canvas");
  source.width = 64;
  source.height = 32;
  const ctx = source.getContext("2d");
  if (ctx === null) throw new Error("pas de contexte 2D");
  let announce: VideoFrameRequestCallback | null = null;
  let time = 0;
  let presented = 0;
  let paused = false;
  Object.defineProperties(source, {
    videoWidth: { value: 64 },
    videoHeight: { value: 32 },
    readyState: { value: 4 },
    playbackRate: { value: 1 },
    paused: { get: () => paused },
    currentTime: { get: () => time },
    requestVideoFrameCallback: {
      value: (callback: VideoFrameRequestCallback) => {
        announce = callback;
        return 1;
      },
    },
    cancelVideoFrameCallback: {
      value: () => {
        announce = null;
      },
    },
  });
  let shown = 0;
  /** Une image neuve, annoncée ; `step` images ont passé depuis la précédente. */
  const show = (period: number, step: number) => {
    shown++;
    ctx.fillStyle = `rgb(${100 + ((shown * 37) % 150)}, 90, 200)`;
    ctx.fillRect(0, 0, 64, 32);
    time += period * step;
    presented += step;
    const callback = announce;
    announce = null;
    callback?.(performance.now(), {
      presentedFrames: presented,
      mediaTime: time,
    } as VideoFrameCallbackMetadata);
  };
  const refresh = () =>
    new Promise<void>((resolve) => {
      nativeRaf.call(window, () => resolve());
    });
  /** L'horloge de la vidéo avance aussi entre deux images, comme dans un navigateur. */
  const play = async (
    images: number,
    period: number,
    step: (i: number) => number,
  ) => {
    for (let i = 0; i < images; i++) {
      show(period, step(i));
      await refresh();
      time += 0.001;
      await refresh();
    }
  };
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, "hidden", {
      value: hidden,
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const nativeRaf = window.requestAnimationFrame;
  let ticks = 0;
  window.requestAnimationFrame = (callback) => {
    ticks++;
    return nativeRaf.call(window, callback);
  };
  const target = document.createElement("canvas");
  const handle = lib.deinterlace(
    source as unknown as HTMLVideoElement,
    target,
    { adaptive: false },
  );
  const gl = target.getContext("webgl2");
  if (handle === null || gl === null) throw new Error("pas de WebGL");
  let uploads = 0;
  let reads = 0;
  const upload = gl.texImage2D.bind(gl) as (...args: unknown[]) => void;
  const read = gl.readPixels.bind(gl) as (...args: unknown[]) => void;
  Object.assign(gl, {
    texImage2D: (...args: unknown[]) => {
      uploads++;
      upload(...args);
    },
    readPixels: (...args: unknown[]) => {
      reads++;
      read(...args);
    },
  });
  const each = () => 1;
  const missing = (i: number) => 1 + (i % 2);
  try {
    let before: IDeinterlaceStatus;
    if (scenario === "pause") {
      await play(15, 0.04, each);
      paused = true;
      await new Promise((resolve) => setTimeout(resolve, 400));
      before = handle.status();
    } else if (scenario === "hidden") {
      await play(40, 0.02, each);
      before = handle.status();
      setHidden(true);
      await new Promise((resolve) => setTimeout(resolve, 300));
      show(0.02, 500);
      setHidden(false);
      await play(20, 0.02, each);
    } else {
      await play(15, 0.02, each);
      await play(90, 0.02, missing);
      before = handle.status();
      source.dispatchEvent(new Event("emptied"));
      await play(130, 0.04, scenario === "zap" ? each : missing);
    }
    shown = uploads = reads = ticks = 0;
    if (scenario === "pause") for (let i = 0; i < 30; i++) await refresh();
    else await play(50, scenario === "hidden" ? 0.02 : 0.04, each);
    const cost = { shown, uploads, reads, ticks };
    if (scenario === "pause") {
      // Un déplacement en pause est montré, et la lecture repart.
      show(0.04, 1);
      await refresh();
      await refresh();
      paused = false;
      source.dispatchEvent(new Event("play"));
      await play(5, 0.04, each);
    }
    return { ...cost, before, after: handle.status() };
  } finally {
    window.requestAnimationFrame = nativeRaf;
    Reflect.deleteProperty(document, "hidden");
    handle.stop();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

// ─────────────────────────────── La suite ───────────────────────────────

const lookup = findChrome();
const b64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    "base64",
  );
const bytesOf = (text: string): Uint8Array =>
  new Uint8Array(Buffer.from(text, "base64"));

// Un test sauté ne s'affiche qu'en gris, sans son nom : le dire en clair, là où
// la personne regarde déjà — la sortie de la commande.
if (lookup.path === null && !lookup.required)
  console.warn(
    `\n⚠  Désentrelaceur sur GPU : tests SAUTÉS, le shader n'est PAS vérifié — ${lookup.reason}.\n`,
  );

if (lookup.path === null && lookup.required)
  describe("désentrelaceur sur GPU", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

describe.skipIf(lookup.path === null)(
  lookup.path === null
    ? `désentrelaceur sur GPU — SAUTÉ, le shader n'est PAS vérifié : ${lookup.reason}`
    : "désentrelaceur sur GPU (Chrome sans écran)",
  () => {
    let chrome: IHeadlessChrome | null = null;
    let gpu = "";
    const LIB = "NodefonyDeinterlace";

    /** Exécute dans la page une des fonctions `page…` ci-dessus. */
    const inPage = <A, R>(
      fn: (arg: A) => R | Promise<R>,
      arg: A,
    ): Promise<R> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<R>(`(${fn.toString()})(${JSON.stringify(arg)})`);
    };

    /** Empaquette le module pour la page (une globale `name`), tel quel ou faussé. */
    const bundleLib = async (name: string, mutant?: IMutant) => {
      let applied = mutant === undefined;
      const bundle = await rolldown({
        input: fileURLToPath(
          new URL("../src/web/video/deinterlace.ts", import.meta.url),
        ),
        logLevel: "silent",
        plugins:
          mutant === undefined
            ? []
            : [
                {
                  name: "mutant",
                  transform(code: string) {
                    if (!code.includes(mutant.from)) return null;
                    applied = true;
                    return code.replace(mutant.from, () => mutant.to);
                  },
                },
              ],
      });
      const { output } = await bundle.generate({ format: "iife", name });
      await bundle.close();
      if (!applied)
        throw new Error(
          `mutant « ${mutant?.name} » : « ${mutant?.from} » n'est plus dans deinterlace.ts`,
        );
      // `var` au niveau du script : le module devient une globale de la page.
      return `${output[0].code}\n;typeof ${name}`;
    };

    beforeAll(async () => {
      const forced = process.env[MUTANT_ENV];
      const mutant = MUTANTS.find((m) => m.name === forced);
      if (forced !== undefined && mutant === undefined)
        throw new Error(
          `${MUTANT_ENV} : mutant inconnu — ${MUTANTS.map((m) => m.name).join(" | ")}`,
        );
      const code = await bundleLib(LIB, mutant);
      chrome = await launchChrome(lookup.path ?? "");
      await chrome.evaluate(code);
    }, LIFE_MS);

    afterAll(async () => {
      await chrome?.close();
      if (process.env.NF_GPU_REPORT === "1") {
        const lines = [...measures].map(
          ([group, d]) =>
            `  ${group.padEnd(46)} ${String(d.samples).padStart(8)} octets · ` +
            `hors arrondi ${d.off} (${((100 * d.off) / d.samples).toFixed(3)} %) · ` +
            `écart max ${d.max} · excès ${d.slack.toFixed(4)}`,
        );
        console.info(
          `\nÉcarts shader / étalon — ${chrome?.product ?? "?"} — ${gpu}\n${lines.join("\n")}\n`,
        );
      }
    });

    /** Pousse `frames` et rend la sortie de chaque dessin. */
    const render = async (
      webgl1: boolean,
      [width, height]: readonly [number, number],
      frames: readonly Uint8Array[],
      draws: readonly IDraw[],
      lib = LIB,
    ): Promise<Uint8Array[]> => {
      const result = await inPage(pageRender, {
        lib,
        keep: lib === LIB,
        webgl1,
        width,
        height,
        frames: frames.map(b64),
        draws: [...draws],
      });
      gpu = result.gpu;
      expect(result.api).toBe(webgl1 ? "webgl1" : "webgl2");
      expect(result.uploadErrors).toEqual([]);
      expect(result.glError).toBe(0);
      expect(result.depth).toBe(Math.min(frames.length, 3));
      expect(result.outputs).toHaveLength(draws.length);
      return result.outputs.map(bytesOf);
    };

    const APIS = [
      ["WebGL 2", false],
      ["WebGL 1 forcé", true],
    ] as const;
    const ORDERS: readonly TFieldOrder[] = ["tff", "bff"];
    /** Les quatre sorties d'un algorithme : deux ordres de trames × deux trames. */
    const fields = (
      algorithm: TDeinterlaceAlgorithm,
      age: 0 | 1,
      chroma: boolean,
    ): IDraw[] =>
      ORDERS.flatMap((order) =>
        [false, true].map((second) => ({
          algorithm,
          age,
          second,
          order,
          chroma,
        })),
      );
    const label = (d: IDraw) => `${d.order} trame ${d.second ? 2 : 1}`;

    /** Trois images en mémoire : l'image dessinée (`age`), sa précédente, sa suivante. */
    const neighbours = (
      [f0, f1, f2]: readonly [Uint8Array, Uint8Array, Uint8Array],
      age: 0 | 1,
    ) =>
      age === 1
        ? { prev: f0, cur: f1, next: f2 }
        : { prev: f1, cur: f2, next: f2 };

    /** Compare chaque sortie à sa valeur attendue ; rend le pire cas, enregistré par famille. */
    const check = (
      group: string,
      outputs: readonly Uint8Array[],
      draws: readonly IDraw[],
      frames: readonly [Uint8Array, Uint8Array, Uint8Array],
      [w, h]: readonly [number, number],
    ): IDeviation => {
      let worst: IDeviation = { samples: 0, off: 0, max: 0, slack: -0.5 };
      draws.forEach((draw, i) => {
        const { prev, cur, next } = neighbours(frames, draw.age);
        const want = expectedOutput(draw, prev, cur, next, w, h);
        const d = record(
          `${group} ${label(draw)}`,
          deviation(outputs[i] ?? new Uint8Array(0), want),
        );
        worst = {
          samples: worst.samples + d.samples,
          off: worst.off + d.off,
          max: Math.max(worst.max, d.max),
          slack: Math.max(worst.slack, d.slack),
        };
      });
      return worst;
    };

    describe.each(APIS)("%s", (_name, webgl1) => {
      const api = webgl1 ? "gl1" : "gl2";

      describe.each(PATTERNS)("motif « %s »", (pattern) => {
        it.each([FULL, ODD])(
          "bwdif avec l'image suivante = l'étalon, à l'octet près (%i × %i)",
          async (...size: [number, number]) => {
            const frames = frames3(pattern, size);
            const draws = fields("bwdif", 1, false);
            const outputs = await render(webgl1, size, frames, draws);
            const d = check(
              `bwdif suivante ${api}`,
              outputs,
              draws,
              frames,
              size,
            );
            expect(verdict(d, true)).toBeNull();
          },
        );

        it.each([FULL, ODD])(
          "bwdif sans attendre la suivante = l'étalon, à l'octet près (%i × %i)",
          async (...size: [number, number]) => {
            const frames = frames3(pattern, size);
            const draws = fields("bwdif", 0, false);
            const outputs = await render(webgl1, size, frames, draws);
            const d = check(
              `bwdif sans attente ${api}`,
              outputs,
              draws,
              frames,
              size,
            );
            expect(verdict(d, true)).toBeNull();
          },
        );

        it("bwdif, chrominance comprise = l'étalon appliqué aux lignes et aux rangées", async () => {
          const frames = frames3(pattern, SHORT);
          const draws = [
            ...fields("bwdif", 1, true),
            ...fields("bwdif", 0, true),
          ];
          const outputs = await render(webgl1, SHORT, frames, draws);
          const d = check(
            `bwdif chrominance ${api}`,
            outputs,
            draws,
            frames,
            SHORT,
          );
          expect(verdict(d, false)).toBeNull();
        });

        it("bwdif d'une image grise : la chrominance ne change rien, à l'octet près", async () => {
          const [f0, f1, f2] = frames3(pattern, FULL);
          const frames = [gray(f0), gray(f1), gray(f2)] as const;
          const draws = [
            ...fields("bwdif", 1, true),
            ...fields("bwdif", 0, true),
          ];
          const outputs = await render(webgl1, FULL, frames, draws);
          // Gris : R = V = B, la recomposition rend la luminance — l'étalon des lignes, seul.
          const plain = [
            ...fields("bwdif", 1, false),
            ...fields("bwdif", 0, false),
          ];
          const d = check(
            `bwdif gris, chrominance ${api}`,
            outputs,
            plain,
            frames,
            FULL,
          );
          expect(verdict(d, true)).toBeNull();
        });

        it("bob = interpolation dans la trame, à l'octet près ; avec chrominance, à l'arrondi près", async () => {
          for (const size of [FULL, ODD, SHORT]) {
            const frames = frames3(pattern, size);
            const plain = fields("bob", 0, false);
            const outputs = await render(webgl1, size, frames, plain);
            const d = check(`bob ${api}`, outputs, plain, frames, size);
            expect(verdict(d, true)).toBeNull();
            // L'étalon dit la même chose que la définition : `filter_intra`.
            plain.forEach((draw, i) => {
              const intra = bwdifReference(
                frames[2],
                frames[2],
                frames[2],
                size[0],
                size[1],
                4,
                keptParity(draw.order, draw.second),
                draw.second,
                true,
              );
              expect(differing(outputs[i] ?? new Uint8Array(0), intra)).toBe(0);
            });
          }
          for (const size of [FULL, SHORT]) {
            const frames = frames3(pattern, size);
            const colour = fields("bob", 0, true);
            const outputs = await render(webgl1, size, frames, colour);
            const d = check(
              `bob chrominance ${api}`,
              outputs,
              colour,
              frames,
              size,
            );
            expect(verdict(d, false)).toBeNull();
          }
        });

        it("blend = ½ ligne + ¼ de chaque voisine, à l'arrondi près, quels que soient l'ordre et la trame", async () => {
          for (const size of [FULL, ODD]) {
            const frames = frames3(pattern, size);
            const draws = fields("blend", 0, true);
            const outputs = await render(webgl1, size, frames, draws);
            const d = check(`blend ${api}`, outputs, draws, frames, size);
            expect(verdict(d, false)).toBeNull();
            for (const other of outputs.slice(1))
              expect(differing(outputs[0] ?? new Uint8Array(0), other)).toBe(0);
          }
        });
      });

      it("bwdif avec une seule image en mémoire retombe sur bob ; avec deux, il est exact", async () => {
        const [w, h] = FULL;
        const [f0, f1] = frames3("bruit", FULL);
        const draws = fields("bwdif", 0, false);
        const alone = await render(webgl1, FULL, [f0], draws);
        const pair = await render(webgl1, FULL, [f0, f1], draws);
        draws.forEach((draw, i) => {
          const one = expectedOutput(draw, null, f0, f0, w, h);
          expect(deviation(alone[i] ?? new Uint8Array(0), one).off).toBe(0);
          const two = expectedOutput(draw, f0, f1, f1, w, h);
          expect(deviation(pair[i] ?? new Uint8Array(0), two).off).toBe(0);
        });
      });

      it("taille mesurée, comparaison d'images par trame, empreinte, image allumée", async () => {
        const [w, h] = FULL;
        const base = frame("bruit", 0, w, h);
        // Une image qui ne diffère que sur les lignes d'une parité, de 60 niveaux.
        const shifted = (parity: number) => {
          const out = Uint8Array.from(base);
          for (let y = parity; y < h; y += 2)
            for (let i = y * w * 4; i < (y + 1) * w * 4; i++)
              if (i % 4 !== 3) out[i] = ((base[i] ?? 0) + 60) % 256;
          return out;
        };
        const black = new Uint8Array(w * h * 4);
        for (let i = 3; i < black.length; i += 4) black[i] = 255;
        const r = await inPage(pageProbe, {
          webgl1,
          width: w,
          height: h,
          base: b64(base),
          oddChanged: b64(shifted(1)),
          evenChanged: b64(shifted(0)),
          black: b64(black),
        });
        expect(r.measured).toEqual([w, h]);
        expect(r.first).toBe(true);
        expect(r.same).toEqual([0, 0, 0]);
        expect(r.odd[0]).toBe(0);
        expect(r.odd[1]).toBeGreaterThan(0);
        expect(r.odd[2]).toBeGreaterThan(0);
        expect(r.even[0]).toBeGreaterThan(0);
        expect(r.even[1]).toBe(0);
        expect(r.lit).toBe(true);
        expect(r.dark).toBe(true);
        expect(r.signatures[1]).toBe(r.signatures[0]);
        expect(r.signatures[2]).not.toBe(r.signatures[0]);
      });

      it.each(ORDERS)(
        "le pilote entier, réglages par défaut (%s) : bob, puis bwdif sans suivante, puis bwdif exact, trame 1 puis 2",
        async (order) => {
          const frames = frames3("bord", SHORT);
          const [f0, f1, f2] = frames;
          const [w, h] = SHORT;
          const r = await inPage(pagePipeline, {
            width: w,
            height: h,
            frames: frames.map(b64),
            options: { fieldOrder: order, webgl1, adaptive: false },
          });
          expect(r.status).toMatchObject({
            api: webgl1 ? "webgl1" : "webgl2",
            algorithm: "bwdif",
            lookahead: true,
            chroma: true,
            clock: "rvfc",
            frames: 3,
            width: w,
            height: h,
            error: null,
            lit: true,
            half: false,
          });
          expect(r.status.fps).toBeCloseTo(25, 6);
          const steps = [
            // 1re image, seule : rien à tisser.
            { prev: null, cur: f0, next: f0, second: false },
            // 2e image : pas encore de suivante.
            { prev: f0, cur: f1, next: f1, second: false },
            // 3e image : c'est la 2e qui est montrée, avec ses deux voisines.
            { prev: f0, cur: f1, next: f2, second: false },
            { prev: f0, cur: f1, next: f2, second: true },
          ];
          expect(r.outputs).toHaveLength(steps.length);
          steps.forEach((step, i) => {
            const want = expectedOutput(
              { algorithm: "bwdif", order, second: step.second, chroma: true },
              step.prev,
              step.cur,
              step.next,
              w,
              h,
            );
            const d = record(
              `pilote ${api} ${order}`,
              deviation(bytesOf(r.outputs[i] ?? ""), want),
            );
            expect(verdict(d, false), `sortie ${i + 1}`).toBeNull();
          });
        },
      );
    });

    it("WebGL 1 et WebGL 2 rendent les mêmes octets, tous algorithmes confondus", async () => {
      for (const pattern of ["bord", "bruit"] as const)
        for (const size of [FULL, SHORT]) {
          const frames = frames3(pattern, size);
          const draws = [
            ...fields("bwdif", 1, true),
            ...fields("bwdif", 0, true),
            ...fields("bwdif", 1, false),
            ...fields("bob", 0, true),
            ...fields("blend", 0, true),
          ];
          const two = await render(false, size, frames, draws);
          const one = await render(true, size, frames, draws);
          draws.forEach((draw, i) => {
            const n = differing(
              two[i] ?? new Uint8Array(0),
              one[i] ?? new Uint8Array(1),
            );
            expect(n, `${pattern} ${draw.algorithm} ${label(draw)}`).toBe(0);
          });
        }
    });

    it("les motifs distinguent ce qu'ils doivent distinguer (un test aveugle ne prouverait rien)", () => {
      const [w, h] = FULL;
      for (const pattern of PATTERNS) {
        const [f0, f1, f2] = frames3(pattern, [w, h]);
        const ref = (order: TFieldOrder, second: boolean, next: Uint8Array) =>
          bwdifReference(
            f0,
            f1,
            next,
            w,
            h,
            4,
            keptParity(order, second),
            second,
          );
        // L'ordre des trames, et la trame montrée.
        expect(
          differing(ref("tff", false, f2), ref("bff", false, f2)),
        ).toBeGreaterThan(0);
        expect(
          differing(ref("tff", false, f2), ref("tff", true, f2)),
        ).toBeGreaterThan(0);
        // bwdif n'est pas bob.
        const bob = bobDefinition(f1, w, h, keptParity("tff", true), false);
        expect(differing(ref("tff", true, f2), bob)).toBeGreaterThan(0);
        // Échanger l'image précédente et la suivante change la sortie — là où
        // elles diffèrent (« lignes » revient à l'identique une image sur deux).
        if (pattern === "lignes") continue;
        const swapped = bwdifReference(f2, f1, f0, w, h, 4, 0, false);
        expect(differing(ref("tff", false, f2), swapped)).toBeGreaterThan(0);
      }
      // L'image suivante compte (2e trame) — sur le motif qui bouge.
      const [f0, f1, f2] = frames3("bord", [w, h]);
      const withNext = bwdifReference(f0, f1, f2, w, h, 4, 1, true);
      const without = bwdifReference(f0, f1, f1, w, h, 4, 1, true);
      expect(differing(withNext, without)).toBeGreaterThan(0);
    });

    describe("le test mord : un shader faussé exprès est vu", () => {
      it.each(MUTANTS)("$name", async (mutant) => {
        if (chrome === null) throw new Error("Chrome n'est pas lancé");
        const lib = `Mutant${MUTANTS.indexOf(mutant)}`;
        await chrome.evaluate(await bundleLib(lib, mutant));
        const webgl1 = mutant.webgl1 === true;
        // La batterie : le bruit (filtres, bornage) et les lignes alternées
        // (tissage : rien ne bouge), en grand pour les lignes de l'image, en
        // 8 lignes pour la chrominance.
        const battery = [
          {
            size: FULL,
            exact: true,
            draws: [
              ...fields("bwdif", 1, false),
              ...fields("bwdif", 0, false),
              ...fields("bob", 0, false),
            ],
          },
          { size: FULL, exact: false, draws: fields("blend", 0, false) },
          {
            size: SHORT,
            exact: false,
            draws: [...fields("bwdif", 1, true), ...fields("bwdif", 0, true)],
          },
        ];
        const seen: string[] = [];
        for (const pattern of ["bruit", "lignes"] as const)
          for (const { size, exact, draws } of battery) {
            const frames = frames3(pattern, size);
            const outputs = await render(webgl1, size, frames, draws, lib);
            draws.forEach((draw, i) => {
              const { prev, cur, next } = neighbours(frames, draw.age);
              const d = record(
                `MUTANT ${mutant.name}`,
                deviation(
                  outputs[i] ?? new Uint8Array(0),
                  expectedOutput(draw, prev, cur, next, size[0], size[1]),
                ),
              );
              const why = verdict(d, exact);
              if (why !== null) seen.push(why);
            });
          }
        expect(
          seen.length,
          "aucune comparaison n'a vu le défaut",
        ).toBeGreaterThan(0);
      });
    });

    describe("coût du pilote (appels comptés, jamais des durées)", () => {
      it("page cachée : les images passées pendant ce temps ne font pas abandonner rVFC", async () => {
        const r = await inPage(pageCost, "hidden");
        expect(r.before).toMatchObject({ clock: "rvfc", half: true });
        expect(r.after).toMatchObject({ clock: "rvfc", half: true });
        expect([r.shown, r.uploads, r.reads]).toEqual([50, 50, 50]);
      });

      it("zap d'une source mal annoncée vers une saine : retour à rVFC, un envoi par image et aucune relecture", async () => {
        const r = await inPage(pageCost, "zap");
        expect(r.before).toMatchObject({ clock: "pixels", half: true });
        expect(r.after).toMatchObject({ clock: "rvfc", half: false });
        expect([r.shown, r.uploads, r.reads]).toEqual([50, 50, 0]);
      });

      it("vidéo en pause : la boucle s'arrête ; un déplacement et la reprise la relancent", async () => {
        const r = await inPage(pageCost, "pause");
        expect([r.ticks, r.uploads, r.reads]).toEqual([0, 0, 0]);
        // Le déplacement fait en pause, puis cinq images de lecture.
        expect(r.after.frames - r.before.frames).toBe(6);
        expect(r.after.clock).toBe("rvfc");
      });

      it("zap vers une source elle aussi mal annoncée : les pixels restent l'horloge (contrôle)", async () => {
        const r = await inPage(pageCost, "zapSilent");
        expect(r.before.clock).toBe("pixels");
        expect(r.after.clock).toBe("pixels");
      });
    });

    // Les trois vidéos figées tournent ENSEMBLE dans la page (`concurrent`) : chacune
    // attend 30 rafraîchissements d'écran, et n'a rien à disputer aux autres.
    describe("échecs", () => {
      it("zap vers une HD anamorphique (même taille annoncée, image livrée plus étroite) : le canvas suit l'image — pas de bande noire à droite", async () => {
        expect(await inPage(pageZapSize, { ticks: 12, first: "good" })).toEqual(
          [32, 24],
        );
      });

      it("une première image vide (Safari) : le canvas prend la taille de la suivante, sans bande noire", async () => {
        const [width] = await inPage(pageZapSize, {
          ticks: 12,
          first: "empty",
        });
        expect(width).toBe(24);
      });

      it("une vidéo longtemps vide (en pause au chargement) : même résultat", async () => {
        const [width] = await inPage(pageZapSize, {
          ticks: 45,
          first: "empty",
        });
        expect(width).toBe(24);
      });

      it("un canvas sans contexte WebGL : `deinterlace` rend null ; `webgl1` force WebGL 1", async () => {
        const r = await inPage(pageContext, undefined);
        expect(r).toEqual({
          refused: true,
          defaultApi: "webgl2",
          forcedApi: "webgl1",
        });
      });

      it.concurrent(
        '5 s de vidéo sans image allumée : onFailure("black"), une seule fois',
        async () => {
          const r = await inPage(pageStall, {
            level: 0,
            announces: false,
            step: 0.24,
            ticks: 30,
          });
          expect(r.played).toBeGreaterThan(7);
          expect(r.failures).toEqual(["black"]);
          expect(r.status.lit).toBe(false);
        },
      );

      it.concurrent(
        "la même vidéo, allumée : aucun échec (contrôle)",
        async () => {
          const r = await inPage(pageStall, {
            level: 200,
            announces: false,
            step: 0.24,
            ticks: 30,
          });
          expect(r.played).toBeGreaterThan(7);
          expect(r.failures).toEqual([]);
          expect(r.status).toMatchObject({
            lit: true,
            frames: 1,
            clock: "pixels",
          });
        },
      );

      it.concurrent(
        '2 s de lecture sans image neuve, navigateur muet : onFailure("frozen"), une seule fois',
        async () => {
          const r = await inPage(pageStall, {
            level: 200,
            announces: true,
            step: 0.24,
            ticks: 30,
          });
          expect(r.failures).toEqual(["frozen"]);
          expect(r.status.lit).toBe(true);
        },
      );
    });
  },
);
