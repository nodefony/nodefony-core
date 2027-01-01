/**
 * Le rendu des objets de l'ITU-R BS.2127-1 (11/2023) sur une COUCHE
 * HORIZONTALE (0+N+0 : 5.1, 7.1, toute disposition d'enceintes à hauteur
 * d'oreille qui fait le tour de l'auditeur) — ADR `0034-media-contrat.md`, D23.
 * Isomorphe, aucun nœud audio : des gains, calculés comme le renderer de
 * référence de l'UER (`ear`, ebu/ebu_adm_renderer), et comparés à lui dans
 * les tests (`tests/bs2127/reference.json`).
 *
 * Deux parties de la norme :
 *  - le PANNER DE POINT (§6.1) : la couche est complétée d'une copie de
 *    chaque enceinte à +30° et à −30° (§6.1.3.1.1 : couche haute et basse
 *    vides), repliée sur son enceinte, et d'une enceinte virtuelle au zénith
 *    et au nadir (§6.1.3.1), centre d'un n-gone virtuel dont le gain se
 *    replie en 1/√n sur le n-gone (§6.1.2.2). Entre la couche et ses
 *    copies : des quadrilatères (§6.1.2.3). Sous 30° de hauteur, une source
 *    reste donc sur sa paire ; au-delà, elle s'étale vers toutes les
 *    enceintes, à égalité au zénith — sans saut. À hauteur d'oreille, c'est
 *    le VBAP à deux dimensions (même direction, puissance constante) ;
 *  - l'ÉTENDUE (§7.3.8) : la source devient une forme `width × height`
 *    (degrés, en « stade ») sur une sphère de 1652 directions virtuelles
 *    (§7.3.8.1), chacune rendue une fois par le panner de point ; un poids
 *    par direction (§7.3.8.2.3), une somme, une normalisation en puissance ;
 *    fondu avec le point en deçà de 10° (§7.3.8.2.2) ; la distance modifie
 *    l'étendue (§7.3.8.2.1 : 360° à distance 0, inchangée à 1).
 *
 * Convention de la lib : azimut POSITIF À DROITE (l'ADM compte à gauche) ;
 * repère x à droite, y devant, z en haut. La norme est symétrique : le
 * miroir ne change aucun gain, seulement le nom des côtés.
 *
 * Hors de ce module : la distance de l'ADM est sans unité (1 = les
 * enceintes) ; la lib y met `distance / REFERENCE_DISTANCE_M`. La
 * profondeur (`depth`), la divergence (§7.3.7), les zones d'exclusion,
 * la décorrélation (`diffuse`, §7.4) et les couches hautes réelles ne sont
 * pas rendues ici (D23, limites).
 */
import {
  REFERENCE_DISTANCE_M,
  isPlaneSpeaker,
  layoutChannels,
  normalizeAzimuth,
  rendersHeight,
  resolveLayout,
} from "./spatial";
import type { ISpeaker, SpeakerLayoutName } from "./spatial";

const RAD = Math.PI / 180;
/** §6.1.3.1.1 : hauteur des copies de la couche du milieu. */
export const BS2127_LAYER_ELEVATION = 30;
/** §7.3.8.1 : rangées de la sphère des directions virtuelles (une tous les 5°). */
const SPREAD_ROWS = 37;
/** §7.3.8.2.3 : largeur du fondu du bord de la forme, en degrés. */
const FADE_DEG = 10;
/** §7.3.8.2.1 : `min_size` de la modification de l'étendue par la distance. */
const MIN_SIZE = 0.2;
/** Tolérances du renderer de référence. */
const EPS_TRIPLET = -1e-11;
const EPS_ROOT = 1e-10;
const HALF_PI = Math.PI / 2;
const QUARTER_PI = Math.PI / 4;
/**
 * Garde des raccourcis de l'étendue : un sinus ou un cosinus à plus de
 * `MARGIN` de son seuil tranche sans `asin` ni `acos` (leur pente est ≥ 1 :
 * l'angle est du même côté, de plus que tout arrondi) ; en deçà, le calcul
 * de la norme, tel quel. `SIDE_MARGIN` : la même garde pour le côté
 * (bande ou cercles), sur des cosinus au carré.
 */
const MARGIN = 1e-9;
const SIDE_MARGIN = 1e-12;

/** Le rendu BS.2127 d'une disposition : gains indexés par CANAL de la destination. */
export interface IBs2127Panner {
  /** Canaux de la destination (le plus haut canal + 1). */
  readonly channels: number;
  /**
   * Gains d'une source ponctuelle de direction (x, y, z) — vecteur non nul,
   * normé ou non — dans `out` (somme des carrés = 1 ; LFE et enceintes
   * hautes à 0). Chemin chaud : n'alloue rien.
   */
  point(x: number, y: number, z: number, out: Float64Array): void;
  /**
   * Gains d'une source étendue (§7.3.8) : direction (x, y, z) et sa
   * longueur comme distance ADM (1 = les enceintes), `width` et `height`
   * en degrés (0 … 360). Une étendue nulle à distance ≥ 1 est un point.
   */
  extent(
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    out: Float64Array,
  ): void;
}

// ───────────────────────── Régions (§6.1.2) ─────────────────────────

type Vec = readonly [number, number, number];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Direction de la lib (azimut positif à droite) → vecteur unitaire x, y, z. */
export function direction(azimuth: number, elevation: number): Vec {
  const az = azimuth * RAD;
  const el = elevation * RAD;
  return [
    Math.sin(az) * Math.cos(el),
    Math.cos(az) * Math.cos(el),
    Math.sin(el),
  ];
}

/**
 * VBAP sur trois enceintes (§6.1.2.1) : `g = p · L⁻¹`, refusé si un gain est
 * négatif, puis normé et borné à [0, 1]. Les positions ne sont pas normées
 * (le centre virtuel d'un n-gone ne l'est pas toujours).
 */
class Triplet {
  /** L⁻¹ = adj(L) / det, L = [a; b; c] (une enceinte par ligne) ; `mij` : ligne i, colonne j. */
  private readonly m00: number;
  private readonly m01: number;
  private readonly m02: number;
  private readonly m10: number;
  private readonly m11: number;
  private readonly m12: number;
  private readonly m20: number;
  private readonly m21: number;
  private readonly m22: number;
  g0 = 0;
  g1 = 0;
  g2 = 0;
  constructor(a: Vec, b: Vec, c: Vec) {
    const [a0, a1, a2] = a;
    const [b0, b1, b2] = b;
    const [c0, c1, c2] = c;
    const det =
      a0 * (b1 * c2 - b2 * c1) -
      a1 * (b0 * c2 - b2 * c0) +
      a2 * (b0 * c1 - b1 * c0);
    this.m00 = (b1 * c2 - b2 * c1) / det;
    this.m01 = (a2 * c1 - a1 * c2) / det;
    this.m02 = (a1 * b2 - a2 * b1) / det;
    this.m10 = (b2 * c0 - b0 * c2) / det;
    this.m11 = (a0 * c2 - a2 * c0) / det;
    this.m12 = (a2 * b0 - a0 * b2) / det;
    this.m20 = (b0 * c1 - b1 * c0) / det;
    this.m21 = (a1 * c0 - a0 * c1) / det;
    this.m22 = (a0 * b1 - a1 * b0) / det;
  }
  /** Les trois gains dans `g0`, `g1`, `g2`, ou `false`. */
  solve(px: number, py: number, pz: number): boolean {
    const g0 = px * this.m00 + py * this.m10 + pz * this.m20;
    const g1 = px * this.m01 + py * this.m11 + pz * this.m21;
    const g2 = px * this.m02 + py * this.m12 + pz * this.m22;
    if (g0 < EPS_TRIPLET || g1 < EPS_TRIPLET || g2 < EPS_TRIPLET) return false;
    const n = Math.sqrt(g0 * g0 + g1 * g1 + g2 * g2);
    this.g0 = Math.min(1, Math.max(0, g0 / n));
    this.g1 = Math.min(1, Math.max(0, g1 / n));
    this.g2 = Math.min(1, Math.max(0, g2 / n));
    return true;
  }
}

/**
 * Une région du panner : un triangle (VBAP, §6.1.2.1), un quadrilatère
 * (§6.1.2.3) ou un n-gone virtuel (§6.1.2.2). Elle écrit les gains de ses
 * sommets dans `ext` (canaux étendus) et rend `true`, ou rend `false` sans
 * rien écrire si la direction n'est pas dans la région. Ses données sont des
 * scalaires et des tableaux typés capturés à la préparation : un appel
 * n'alloue rien (ni itérateur, ni fermeture, ni tableau).
 */
type Region = (
  px: number,
  py: number,
  pz: number,
  ext: Float64Array,
) => boolean;

/**
 * n-gone virtuel (§6.1.2.2) : un triangle par arête, avec le centre ; le
 * gain du centre se replie en `downmix` sur chaque sommet, puis on norme.
 * `ring` : les canaux étendus des sommets, dans l'ordre du tour.
 */
function virtualNgon(
  ring: readonly number[],
  positions: readonly Vec[],
  centre: Vec,
): Region {
  const n = ring.length;
  const downmix = 1 / Math.sqrt(n);
  const channels = Int32Array.from(ring);
  const triplets = ring.map(
    (_, i) =>
      new Triplet(
        positions[i] ?? [0, 0, 0],
        positions[(i + 1) % n] ?? [0, 0, 0],
        centre,
      ),
  );
  return (px, py, pz, ext) => {
    for (let i = 0; i < n; i++) {
      // `at` : `undefined` possible sous toutes les options du compilateur.
      const t = triplets.at(i);
      if (!t?.solve(px, py, pz)) continue;
      const j = i + 1 === n ? 0 : i + 1;
      const c = t.g2 * downmix;
      // Les autres sommets reçoivent le centre seul.
      let sum = 0;
      for (let k = 0; k < n; k++) {
        const v = c + (k === i ? t.g0 : k === j ? t.g1 : 0);
        ext[channels[k] ?? 0] = v;
        sum += v * v;
      }
      const norm = Math.sqrt(sum);
      for (let k = 0; k < n; k++) {
        const at = channels[k] ?? 0;
        ext[at] = (ext[at] ?? 0) / norm;
      }
      return true;
    }
    return false;
  };
}

const inRange = (r: number): boolean => r > -EPS_ROOT && r < 1 + EPS_ROOT;
const clamp01 = (r: number): number => Math.min(1, Math.max(0, r));

/**
 * Un axe du quadrilatère (§6.1.2.3) : le paramètre x ∈ [0, 1] tel que la
 * direction soit dans le plan de l'origine, de a + x(b − a) et de
 * d + x(c − d) — racine de `(p·P₀)x² + (p·P₁)x + p·P₂` ; `NaN` hors du
 * quadrilatère.
 */
function panAxis(
  a: Vec,
  b: Vec,
  c: Vec,
  d: Vec,
): (px: number, py: number, pz: number) => number {
  const [ax, ay, az] = cross(sub(b, a), sub(c, d));
  const [bx, by, bz] = add(cross(a, sub(c, d)), cross(sub(b, a), d));
  const [cx, cy, cz] = cross(a, d);
  return (px, py, pz) => {
    const qa = ax * px + ay * py + az * pz;
    const qb = bx * px + by * py + bz * pz;
    const qc = cx * px + cy * py + cz * pz;
    // Coefficient de tête nul : `numpy.roots` retire les zéros de tête.
    if (qa === 0) {
      if (qb === 0) return Number.NaN;
      const r = -qc / qb;
      return inRange(r) ? clamp01(r) : Number.NaN;
    }
    const disc = qb * qb - 4 * qa * qc;
    if (disc < 0) {
      // Racines complexes : retenues si la partie imaginaire est négligeable.
      if (Math.sqrt(-disc) / Math.abs(2 * qa) >= EPS_ROOT) return Number.NaN;
      const r = -qb / (2 * qa);
      return inRange(r) ? clamp01(r) : Number.NaN;
    }
    // Forme stable (Numerical Recipes § 5.6) : sur un quadrilatère aux
    // bords parallèles, `qa` vaut ~1e-17 et la formule d'école perd la
    // petite racine par annulation — `numpy.roots` (valeurs propres) non.
    const q = -0.5 * (qb + (qb < 0 ? -1 : 1) * Math.sqrt(disc));
    const r1 = q / qa;
    const r2 = q === 0 ? r1 : qc / q;
    if (inRange(r1)) return clamp01(r1);
    if (inRange(r2)) return clamp01(r2);
    return Number.NaN;
  };
}

/**
 * Quadrilatère (§6.1.2.3) : sommets dans l'ordre du tour (a, b, c, d) ;
 * gains `(1−x)(1−y), x(1−y), xy, (1−x)y`, refusés si leur somme pondérée
 * pointe à l'opposé, puis normés.
 */
function quad(
  channels: readonly [number, number, number, number],
  v: readonly [Vec, Vec, Vec, Vec],
): Region {
  const [a, b, c, d] = v;
  const panX = panAxis(a, b, c, d);
  const panY = panAxis(b, c, d, a);
  const [ca, cb, cc, cd] = channels;
  const [ax, ay, az] = a;
  const [bx, by, bz] = b;
  const [cx, cy, cz] = c;
  const [dx, dy, dz] = d;
  return (px, py, pz, ext) => {
    const x = panX(px, py, pz);
    if (Number.isNaN(x)) return false;
    const y = panY(px, py, pz);
    if (Number.isNaN(y)) return false;
    const ga = (1 - x) * (1 - y);
    const gb = x * (1 - y);
    const gc = x * y;
    const gd = (1 - x) * y;
    // (Σ gᵢ·vᵢ) · p ≤ 0 : la direction est derrière le quadrilatère.
    const s =
      (ga * ax + gb * bx + gc * cx + gd * dx) * px +
      (ga * ay + gb * by + gc * cy + gd * dy) * py +
      (ga * az + gb * bz + gc * cz + gd * dz) * pz;
    if (s <= 0) return false;
    const n = Math.sqrt(ga * ga + gb * gb + gc * gc + gd * gd);
    ext[ca] = ga / n;
    ext[cb] = gb / n;
    ext[cc] = gc / n;
    ext[cd] = gd / n;
    return true;
  };
}

// ───────────────────────── Le panner de point (§6.1) ─────────────────────────

/**
 * Le rendu BS.2127 d'une disposition, préparé une fois par disposition (les
 * 1652 directions de l'étendue comprises) ; `null` si la
 * disposition sort du cas traité ici — une enceinte haute de placement, ou
 * un arc de 180° ou plus sans enceinte (la couche ne fait pas le tour : le
 * VBAP à deux dimensions de `vbapPanner` reste alors en service).
 */
export function bs2127Panner(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): IBs2127Panner | null {
  // Préparé une fois par disposition : chaque tranche, à chaque changement
  // de mode, reprend le même (ses tampons ne servent que pendant un appel).
  const cached =
    typeof layout === "string" ? NAMED.get(layout) : CUSTOM.get(layout);
  if (cached !== undefined) return cached;
  const made = prepare(layout);
  if (typeof layout === "string") NAMED.set(layout, made);
  else CUSTOM.set(layout, made);
  return made;
}

const NAMED = new Map<SpeakerLayoutName, IBs2127Panner | null>();
const CUSTOM = new WeakMap<readonly ISpeaker[], IBs2127Panner | null>();

function prepare(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): IBs2127Panner | null {
  if (!rendersHeight(layout)) return null;
  const mid = resolveLayout(layout)
    .filter(isPlaneSpeaker)
    .map((s) => ({
      channel: s.channel,
      azimuth: normalizeAzimuth(s.azimuth),
      elevation: s.elevation ?? 0,
    }))
    // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, le paquet compile en ES2022 ; le tableau vient de `map`.
    .sort((a, b) => a.azimuth - b.azimuth);
  const n = mid.length;
  const channels = layoutChannels(layout);
  // Canaux étendus : 0 … n−1 la couche, n … 2n−1 ses copies hautes,
  // 2n … 3n−1 ses copies basses (repliées chacune sur son enceinte, §6.1.3.1.1).
  const pos: Vec[] = [];
  for (const layer of [0, BS2127_LAYER_ELEVATION, -BS2127_LAYER_ELEVATION])
    for (const s of mid)
      pos.push(direction(s.azimuth, layer === 0 ? s.elevation : layer));
  const ringOf = (offset: number) => mid.map((_, i) => offset + i);
  const at = (k: number): Vec => pos[k] ?? [0, 0, 0];
  // §6.1.3.1 : zénith et nadir virtuels, en premier comme dans la référence ;
  // puis les quadrilatères, par arête : vers le haut, vers le bas.
  const ngons: readonly Region[] = [
    virtualNgon(ringOf(n), ringOf(n).map(at), [0, 0, 1]),
    virtualNgon(ringOf(2 * n), ringOf(2 * n).map(at), [0, 0, -1]),
  ];
  const quads: Region[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    quads.push(
      quad([i, j, n + j, n + i], [at(i), at(j), at(n + j), at(n + i)]),
      quad(
        [i, j, 2 * n + j, 2 * n + i],
        [at(i), at(j), at(2 * n + j), at(2 * n + i)],
      ),
    );
  }
  const ngonCount = ngons.length;
  const quadCount = quads.length;
  const ext = new Float64Array(3 * n);
  const channelOf = Int32Array.from(mid, (s) => s.channel);
  /** La première région qui prend la direction a écrit `ext`. */
  const locate = (px: number, py: number, pz: number): boolean => {
    for (let r = 0; r < ngonCount; r++)
      if (ngons[r]?.(px, py, pz, ext)) return true;
    for (let r = 0; r < quadCount; r++)
      if (quads[r]?.(px, py, pz, ext)) return true;
    return false;
  };
  /** Gains de la couche (n), repliés et normés ; `false` si aucune région (jamais pour un vecteur non nul). */
  const pointMid = (
    x: number,
    y: number,
    z: number,
    g: Float64Array,
  ): boolean => {
    const len = Math.sqrt(x * x + y * y + z * z);
    ext.fill(0);
    if (!locate(x / len, y / len, z / len)) return false;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = (ext[i] ?? 0) + (ext[n + i] ?? 0) + (ext[2 * n + i] ?? 0);
      g[i] = v;
      sum += v * v;
    }
    const norm = Math.sqrt(sum);
    for (let i = 0; i < n; i++) g[i] = (g[i] ?? 0) / norm;
    return true;
  };

  // §7.3.8.1 : la sphère des directions virtuelles, rangée par rangée (une
  // hauteur par rangée), et leurs gains.
  const rowStart = new Int32Array(SPREAD_ROWS + 1);
  const rowSin = new Float64Array(SPREAD_ROWS);
  const rowCos = new Float64Array(SPREAD_ROWS);
  const rowEl = (r: number) => -90 + (180 * r) / (SPREAD_ROWS - 1);
  let vCount = 0;
  for (let r = 0; r < SPREAD_ROWS; r++) {
    const el = rowEl(r) * RAD;
    rowSin[r] = Math.sin(el);
    rowCos[r] = Math.cos(el);
    vCount += Math.max(1, Math.round(Math.cos(el) * 2 * (SPREAD_ROWS - 1)));
    rowStart[r + 1] = vCount;
  }
  const vPos = new Float64Array(3 * vCount);
  const vGains = new Float64Array(vCount * n);
  const one = new Float64Array(n);
  for (let r = 0; r < SPREAD_ROWS; r++) {
    const start = rowStart[r] ?? 0;
    const count = (rowStart[r + 1] ?? 0) - start;
    for (let k = 0; k < count; k++) {
      const v = start + k;
      const [x, y, z] = direction((360 * k) / count, rowEl(r));
      vPos[3 * v] = x;
      vPos[3 * v + 1] = y;
      vPos[3 * v + 2] = z;
      pointMid(x, y, z, one);
      vGains.set(one, v * n);
    }
  }
  const pointG = new Float64Array(n);
  const spreadG = new Float64Array(n);

  const writeOut = (g: Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let i = 0; i < n; i++) out[channelOf[i] ?? 0] = g[i] ?? 0;
  };

  /**
   * §7.3.8.2.3 : les poids de la forme sur les directions virtuelles, et
   * dans la même passe la somme pondérée de leurs gains, dans `spreadG`
   * (non normée). Le poids de chaque direction est celui de la norme, au bit
   * près ; seuls changent les calculs qu'on ne fait pas :
   *  - une direction à plus de `circlePos + radius + fade` de la source est
   *    hors de la forme (inégalité triangulaire) : un produit scalaire, et
   *    la rangée entière si sa hauteur l'exclut ;
   *  - le côté (bande entre les cercles, ou cercles) se lit sur des
   *    cosinus, sans `atan2` ; le poids 1 (dans la forme) et le poids 0
   *    (au-delà du fondu) sur un sinus ou un cosinus, sans `asin` ni `acos`.
   *  Près d'un seuil ({@link MARGIN}), le calcul de la norme, tel quel.
   */
  const spread = (
    x: number,
    y: number,
    z: number,
    widthDeg: number,
    heightDeg: number,
  ) => {
    let w = (widthDeg * RAD) / 2;
    let h = (heightDeg * RAD) / 2;
    // La base qui tourne (0, 1, 0) vers la source ; près des pôles, azimut 0.
    // `hypot` gardé ici et dans `extent` : une racine écrite à la main y
    // change le dernier bit de la base, que les `asin` / `acos` de la forme
    // amplifient près de leurs bornes (mesuré au banc : 1e-10 sur un gain,
    // contre 4e-16 ainsi).
    const len = Math.hypot(x, y, z);
    const el = Math.asin(Math.max(-1, Math.min(1, z / len)));
    const az = Math.abs(el) > (90 - 1e-5) * RAD ? 0 : Math.atan2(x, y);
    const sa = Math.sin(az);
    const ca = Math.cos(az);
    const se = Math.sin(el);
    const ce = Math.cos(el);
    const radius = Math.min(w, h);
    // Droite (R), avant (F), haut (U) de la source ; plus haute que large,
    // R et U échangés : la forme couchée sur le côté.
    const tall = h > w;
    if (tall) {
      const t = w;
      w = h;
      h = t;
    }
    const r0 = tall ? -sa * se : ca;
    const r1 = tall ? -ca * se : -sa;
    const r2 = tall ? ce : 0;
    const f0 = sa * ce;
    const f1 = ca * ce;
    const f2 = se;
    const u0 = tall ? ca : -sa * se;
    const u1 = tall ? -sa : -ca * se;
    const u2 = tall ? 0 : ce;
    // Les deux bouts se rejoignent derrière (largeur de π/2 à π).
    // (numpy.interp de la référence, en scalaires : rien d'alloué.)
    const widthMod =
      w <= HALF_PI
        ? w
        : w >= Math.PI
          ? Math.PI + h
          : seg(w, HALF_PI, Math.PI, HALF_PI, Math.PI + h);
    w =
      h <= QUARTER_PI
        ? widthMod
        : h >= HALF_PI
          ? w
          : seg(h, QUARTER_PI, HALF_PI, widthMod, w);
    const circlePos = w - radius;
    // Centres des deux cercles, de part et d'autre de la source, sur l'équateur local.
    const cs = Math.sin(circlePos);
    const cc = Math.cos(circlePos);
    const l0 = -cs * r0 + cc * f0;
    const l1 = -cs * r1 + cc * f1;
    const l2 = -cs * r2 + cc * f2;
    const m0 = cs * r0 + cc * f0;
    const m1 = cs * r1 + cc * f1;
    const m2 = cs * r2 + cc * f2;
    const fade = FADE_DEG * RAD;
    const fadeEnd = radius + fade;
    // Les seuils, garde comprise ; ±2 : un seuil qu'aucune direction n'atteint.
    const far = circlePos + fadeEnd;
    const cosFar = far >= Math.PI ? -2 : Math.cos(far) - MARGIN;
    const cosSide = circlePos >= Math.PI ? -1 : cc;
    const side = cosSide * Math.abs(cosSide);
    const sinIn = radius >= HALF_PI ? 2 : Math.sin(radius) - MARGIN;
    const sinOut = fadeEnd >= HALF_PI ? 2 : Math.sin(fadeEnd) + MARGIN;
    const cosIn = radius >= Math.PI ? -2 : Math.cos(radius) + MARGIN;
    const cosOut = fadeEnd >= Math.PI ? -2 : Math.cos(fadeEnd) - MARGIN;
    // Le cosinus de la hauteur de la source : celui d'une rangée avec elle
    // majore v·F sur toute la rangée.
    const fc = Math.sqrt(Math.max(0, 1 - f2 * f2));
    const rowFar = cosFar - MARGIN;
    spreadG.fill(0);
    for (let r = 0; r < SPREAD_ROWS; r++) {
      if ((rowCos[r] ?? 0) * fc + (rowSin[r] ?? 0) * f2 < rowFar) continue;
      const end = rowStart[r + 1] ?? 0;
      for (let v = rowStart[r] ?? 0; v < end; v++) {
        const o = 3 * v;
        const vx = vPos[o] ?? 0;
        const vy = vPos[o + 1] ?? 0;
        const vz = vPos[o + 2] ?? 0;
        const fy = vx * f0 + vy * f1 + vz * f2;
        if (fy < cosFar) continue;
        const fx = vx * r0 + vy * r1 + vz * r2;
        // |atan2(fx, fy)| ≤ circlePos ⇔ fy ≥ cos(circlePos)·hypot(fx, fy),
        // comparés par leurs carrés signés (pas de racine).
        const t = fy * Math.abs(fy) - side * (fx * fx + fy * fy);
        const band =
          t > SIDE_MARGIN ||
          (t >= -SIDE_MARGIN &&
            Math.abs(Math.atan2(clamp1(fx), clamp1(fy))) <= circlePos);
        let wv = 1;
        if (band) {
          const fz = clamp1(vx * u0 + vy * u1 + vz * u2);
          const s = Math.abs(fz);
          if (s >= sinOut) continue;
          if (s > sinIn) {
            const distance = Math.abs(Math.asin(fz)) - radius;
            if (distance >= fade) continue;
            if (distance > 0) wv = 1 - distance / fade;
          }
        } else {
          const dl = vx * l0 + vy * l1 + vz * l2;
          const dm = vx * m0 + vy * m1 + vz * m2;
          // Le plus proche des deux centres : le plus grand cosinus.
          const near = clamp1(dl > dm ? dl : dm);
          if (near <= cosOut) continue;
          if (near < cosIn) {
            const distance = Math.acos(near) - radius;
            if (distance >= fade) continue;
            if (distance > 0) wv = 1 - distance / fade;
          }
        }
        const base = v * n;
        for (let i = 0; i < n; i++)
          spreadG[i] = (spreadG[i] ?? 0) + wv * (vGains[base + i] ?? 0);
      }
    }
  };

  /** §7.3.8.2.2 : le fondu point ↔ étalement, puis les gains. */
  const spreadMid = (
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    g: Float64Array,
  ) => {
    const amount = Math.min(1, Math.max(0, Math.max(width, height) / FADE_DEG));
    if (amount < 1) pointMid(x, y, z, pointG);
    if (amount > 1e-10) {
      spread(
        x,
        y,
        z,
        Math.max(width, FADE_DEG / 2),
        Math.max(height, FADE_DEG / 2),
      );
      let sum = 0;
      for (let i = 0; i < n; i++) sum += (spreadG[i] ?? 0) ** 2;
      const norm = Math.sqrt(sum);
      for (let i = 0; i < n; i++) spreadG[i] = (spreadG[i] ?? 0) / norm;
    }
    for (let i = 0; i < n; i++) {
      const pg = amount < 1 ? (pointG[i] ?? 0) : 0;
      const sg = amount > 1e-10 ? (spreadG[i] ?? 0) : 0;
      g[i] = Math.sqrt((1 - amount) * pg * pg + amount * sg * sg);
    }
  };

  const mixG = new Float64Array(n);
  return {
    channels,
    point(x, y, z, out) {
      if (!pointMid(x, y, z, mixG)) mixG.fill(0);
      writeOut(mixG, out);
    },
    extent(x, y, z, width, height, out) {
      const distance = Math.hypot(x, y, z);
      // `safe_norm_position` de la référence : une source au centre regarde devant.
      if (distance < 1e-10) {
        x = 0;
        y = 1;
        z = 0;
      }
      const w = extentMod(width, distance);
      const h = extentMod(height, distance);
      if (w === 0 && h === 0) {
        if (!pointMid(x, y, z, mixG)) mixG.fill(0);
      } else spreadMid(x, y, z, w, h, mixG);
      writeOut(mixG, out);
    },
  };
}

/**
 * §7.3.8.2.1 : l'étendue vue à la distance `distance` (ADM : 1 = les
 * enceintes) — 360° à 0, inchangée à 1, plus étroite au-delà.
 */
export function extentMod(extent: number, distance: number): number {
  // (numpy.interp de la référence, en scalaires : rien d'alloué.)
  const size =
    extent <= 0
      ? MIN_SIZE
      : extent >= 360
        ? 1
        : seg(extent, 0, 360, MIN_SIZE, 1);
  const extent1 = (4 * Math.atan2(size, 1)) / RAD;
  const seen = (4 * Math.atan2(size, distance)) / RAD;
  if (seen <= 0) return 0;
  if (seen <= extent1) return seg(seen, 0, extent1, 0, extent);
  if (seen >= 360) return 360;
  return seg(seen, extent1, 360, extent, 360);
}

/** La distance ADM d'une distance de la lib (m) : 1 à la distance de référence. */
export const admDistance = (metres: number): number =>
  metres / REFERENCE_DISTANCE_M;

const clamp1 = (v: number) => (v > 1 ? 1 : v < -1 ? -1 : v);

/** Le segment (x0, y0) → (x1, y1) en x, x0 < x ≤ x1 (une pièce de `numpy.interp`). */
const seg = (
  x: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): number => y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
