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

/**
 * Une région du panner : un triangle (VBAP, §6.1.2.1), un quadrilatère
 * (§6.1.2.3) ou un n-gone virtuel (§6.1.2.2). `handle` écrit les gains de
 * ses sommets dans `ext` (canaux étendus) et rend `true`, ou rend
 * `false` sans rien écrire si la direction n'est pas dans la région.
 */
interface IRegion {
  handle(px: number, py: number, pz: number, ext: Float64Array): boolean;
}

type Vec = readonly [number, number, number];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot3 = (a: Vec, px: number, py: number, pz: number): number =>
  a[0] * px + a[1] * py + a[2] * pz;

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
    const n = Math.hypot(g0, g1, g2);
    this.g0 = Math.min(1, Math.max(0, g0 / n));
    this.g1 = Math.min(1, Math.max(0, g1 / n));
    this.g2 = Math.min(1, Math.max(0, g2 / n));
    return true;
  }
}

/**
 * n-gone virtuel (§6.1.2.2) : un triangle par arête, avec le centre ; le
 * gain du centre se replie en `downmix` sur chaque sommet, puis on norme.
 * `ring` : les canaux étendus des sommets, dans l'ordre du tour.
 */
function virtualNgon(
  ring: readonly number[],
  positions: readonly Vec[],
  centre: Vec,
): IRegion {
  const n = ring.length;
  const downmix = 1 / Math.sqrt(n);
  const triangles = ring.map((_, i) => {
    const j = (i + 1) % n;
    return {
      a: ring[i] ?? 0,
      b: ring[j] ?? 0,
      t: new Triplet(
        positions[i] ?? [0, 0, 0],
        positions[j] ?? [0, 0, 0],
        centre,
      ),
    };
  });
  return {
    handle(px, py, pz, ext) {
      for (const { a, b, t } of triangles) {
        if (!t.solve(px, py, pz)) continue;
        const c = t.g2 * downmix;
        // Les autres sommets reçoivent le centre seul.
        let sum = 0;
        for (const k of ring) {
          const v = c + (k === a ? t.g0 : k === b ? t.g1 : 0);
          ext[k] = v;
          sum += v * v;
        }
        const norm = Math.sqrt(sum);
        for (const k of ring) ext[k] = (ext[k] ?? 0) / norm;
        return true;
      }
      return false;
    },
  };
}

/**
 * Un axe du quadrilatère (§6.1.2.3) : le paramètre x ∈ [0, 1] tel que la
 * direction soit dans le plan de l'origine, de a + x(b − a) et de
 * d + x(c − d) — racine de `(p·P₀)x² + (p·P₁)x + p·P₂`.
 */
function panAxis(
  a: Vec,
  b: Vec,
  c: Vec,
  d: Vec,
): (px: number, py: number, pz: number) => number {
  const p0 = cross(sub(b, a), sub(c, d));
  const p1 = add(cross(a, sub(c, d)), cross(sub(b, a), d));
  const p2 = cross(a, d);
  return (px, py, pz) => {
    const qa = dot3(p0, px, py, pz);
    const qb = dot3(p1, px, py, pz);
    const qc = dot3(p2, px, py, pz);
    const inRange = (r: number) => r > -EPS_ROOT && r < 1 + EPS_ROOT;
    // Coefficient de tête nul : `numpy.roots` retire les zéros de tête.
    if (qa === 0) {
      if (qb === 0) return Number.NaN;
      const r = -qc / qb;
      return inRange(r) ? Math.min(1, Math.max(0, r)) : Number.NaN;
    }
    const disc = qb * qb - 4 * qa * qc;
    if (disc < 0) {
      // Racines complexes : retenues si la partie imaginaire est négligeable.
      if (Math.sqrt(-disc) / Math.abs(2 * qa) >= EPS_ROOT) return Number.NaN;
      const r = -qb / (2 * qa);
      return inRange(r) ? Math.min(1, Math.max(0, r)) : Number.NaN;
    }
    // Forme stable (Numerical Recipes § 5.6) : sur un quadrilatère aux
    // bords parallèles, `qa` vaut ~1e-17 et la formule d'école perd la
    // petite racine par annulation — `numpy.roots` (valeurs propres) non.
    const q = -0.5 * (qb + (qb < 0 ? -1 : 1) * Math.sqrt(disc));
    const r1 = q / qa;
    const r2 = q === 0 ? r1 : qc / q;
    if (inRange(r1)) return Math.min(1, Math.max(0, r1));
    if (inRange(r2)) return Math.min(1, Math.max(0, r2));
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
): IRegion {
  const [a, b, c, d] = v;
  const panX = panAxis(a, b, c, d);
  const panY = panAxis(b, c, d, a);
  const [ca, cb, cc, cd] = channels;
  return {
    handle(px, py, pz, ext) {
      const x = panX(px, py, pz);
      const y = panY(px, py, pz);
      if (Number.isNaN(x) || Number.isNaN(y)) return false;
      const ga = (1 - x) * (1 - y);
      const gb = x * (1 - y);
      const gc = x * y;
      const gd = (1 - x) * y;
      // (Σ gᵢ·vᵢ) · p ≤ 0 : la direction est derrière le quadrilatère.
      const [ax, ay, az] = a;
      const [bx, by, bz] = b;
      const [cx, cy, cz] = c;
      const [dx, dy, dz] = d;
      const s =
        (ga * ax + gb * bx + gc * cx + gd * dx) * px +
        (ga * ay + gb * by + gc * cy + gd * dy) * py +
        (ga * az + gb * bz + gc * cz + gd * dz) * pz;
      if (s <= 0) return false;
      const n = Math.hypot(ga, gb, gc, gd);
      ext[ca] = ga / n;
      ext[cb] = gb / n;
      ext[cc] = gc / n;
      ext[cd] = gd / n;
      return true;
    },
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
  const regions: IRegion[] = [];
  const ringOf = (offset: number) => mid.map((_, i) => offset + i);
  const at = (k: number): Vec => pos[k] ?? [0, 0, 0];
  // §6.1.3.1 : zénith et nadir virtuels, en premier comme dans la référence.
  regions.push(virtualNgon(ringOf(n), ringOf(n).map(at), [0, 0, 1]));
  regions.push(virtualNgon(ringOf(2 * n), ringOf(2 * n).map(at), [0, 0, -1]));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    regions.push(
      quad([i, j, n + j, n + i], [at(i), at(j), at(n + j), at(n + i)]),
    );
    regions.push(
      quad(
        [i, j, 2 * n + j, 2 * n + i],
        [at(i), at(j), at(2 * n + j), at(2 * n + i)],
      ),
    );
  }
  const ext = new Float64Array(3 * n);
  const channelOf = Int32Array.from(mid, (s) => s.channel);
  /** Gains de la couche (n), repliés et normés ; `false` si aucune région (jamais pour un vecteur non nul). */
  const pointMid = (
    x: number,
    y: number,
    z: number,
    g: Float64Array,
  ): boolean => {
    const len = Math.hypot(x, y, z);
    const px = x / len;
    const py = y / len;
    const pz = z / len;
    ext.fill(0);
    let found = false;
    for (const r of regions)
      if (r.handle(px, py, pz, ext)) {
        found = true;
        break;
      }
    if (!found) return false;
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

  // §7.3.8.1 : la sphère des directions virtuelles, et leurs gains.
  const virtual: number[] = [];
  for (let r = 0; r < SPREAD_ROWS; r++) {
    const el = -90 + (180 * r) / (SPREAD_ROWS - 1);
    const count = Math.max(
      1,
      Math.round(Math.cos(el * RAD) * 2 * (SPREAD_ROWS - 1)),
    );
    for (let k = 0; k < count; k++)
      virtual.push(...direction((360 * k) / count, el));
  }
  const vCount = virtual.length / 3;
  const vPos = Float64Array.from(virtual);
  const vGains = new Float64Array(vCount * n);
  const one = new Float64Array(n);
  for (let v = 0; v < vCount; v++) {
    pointMid(vPos[3 * v] ?? 0, vPos[3 * v + 1] ?? 0, vPos[3 * v + 2] ?? 1, one);
    vGains.set(one, v * n);
  }
  const weights = new Float64Array(vCount);
  const pointG = new Float64Array(n);
  const spreadG = new Float64Array(n);

  const writeOut = (g: Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let i = 0; i < n; i++) out[channelOf[i] ?? 0] = g[i] ?? 0;
  };

  /** §7.3.8.2.3 : les poids de la forme sur les directions virtuelles. */
  const weigh = (
    x: number,
    y: number,
    z: number,
    widthDeg: number,
    heightDeg: number,
  ) => {
    let w = (widthDeg * RAD) / 2;
    let h = (heightDeg * RAD) / 2;
    // La base qui tourne (0, 1, 0) vers la source ; près des pôles, azimut 0.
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
    for (let v = 0; v < vCount; v++) {
      const vx = vPos[3 * v] ?? 0;
      const vy = vPos[3 * v + 1] ?? 0;
      const vz = vPos[3 * v + 2] ?? 0;
      const cx = clamp1(vx * r0 + vy * r1 + vz * r2);
      const cy = clamp1(vx * f0 + vy * f1 + vz * f2);
      let distance: number;
      if (Math.abs(Math.atan2(cx, cy)) <= circlePos)
        distance =
          Math.abs(Math.asin(clamp1(vx * u0 + vy * u1 + vz * u2))) - radius;
      else
        distance =
          Math.min(
            Math.acos(clamp1(vx * l0 + vy * l1 + vz * l2)),
            Math.acos(clamp1(vx * m0 + vy * m1 + vz * m2)),
          ) - radius;
      weights[v] =
        distance <= 0 ? 1 : distance >= fade ? 0 : 1 - distance / fade;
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
      weigh(
        x,
        y,
        z,
        Math.max(width, FADE_DEG / 2),
        Math.max(height, FADE_DEG / 2),
      );
      spreadG.fill(0);
      for (let v = 0; v < vCount; v++) {
        const wv = weights[v] ?? 0;
        if (wv === 0) continue;
        const base = v * n;
        for (let i = 0; i < n; i++)
          spreadG[i] = (spreadG[i] ?? 0) + wv * (vGains[base + i] ?? 0);
      }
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
