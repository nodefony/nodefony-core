/**
 * Désentrelacement par le GPU du NAVIGATEUR (WebGL 2, sinon WebGL 1).
 *
 * La télévision diffusée est souvent du H.264 ENTRELACÉ : chaque image codée porte deux
 * demi-images (« trames ») prises à 1/50 s d'écart — lignes paires (trame
 * haute), lignes impaires (trame basse). Les navigateurs l'affichent telle
 * quelle : tout ce qui bouge se dédouble. Un serveur qui copie la vidéo sans
 * la ré-encoder ne peut pas la désentrelacer : c'est le client qui le fait, ici.
 *
 * ALGORITHME — `bwdif` de ffmpeg (libavfilter/bwdifdsp.c, « Bob Weaver » :
 * yadif + filtre Weston 3 trames de la BBC), transposé ligne pour ligne en
 * shader, en mode `send_field` : chaque image source donne DEUX sorties, une
 * par trame, à son instant (50 images/s). Les lignes de la trame montrée sont
 * recopiées ; les lignes manquantes sont :
 * - là où rien ne bouge, TISSÉES depuis les trames voisines (pleine résolution) ;
 * - là où ça bouge, INTERPOLÉES dans la trame (filtre vertical 4 lignes), le
 *   résultat étant borné par la différence temporelle mesurée (`diff`).
 *
 * IMAGE SUIVANTE — bwdif lit l'image précédente, la courante ET la suivante.
 * Par défaut (`lookahead`) on attend donc la suivante : le calcul est celui
 * de ffmpeg (cf {@link bwdifReference}), et l'image prend une image (40 ms) de
 * retard sur le son. `lookahead: false` : aucun retard, la suivante est
 * remplacée par la courante (les termes « futur » s'annulent) — la 2e trame
 * de chaque image est alors moins bien reconstruite sur les objets fins et rapides.
 *
 * CADENCE — `requestAnimationFrame` cadence l'affichage ;
 * `requestVideoFrameCallback` (WICG) dit QUELLE image vient d'être présentée
 * (`presentedFrames`, `mediaTime`) : une image n'est envoyée au GPU qu'une
 * fois, la 2e trame est dessinée une demi-période plus tard. Si ce rappel ne
 * vient pas (constaté sur certains moteurs quand la vidéo est couverte), les
 * images sont reconnues par comparaison de pixels (`clock: "pixels"`).
 *
 * La `<video>` reste dessous, et c'est elle qui joue le son.
 */

/** `bwdif` adaptatif au mouvement · `bob` interpolation dans la trame · `blend` mélange des deux trames (25 i/s). */
export type TDeinterlaceAlgorithm = "bwdif" | "bob" | "blend";
/** Ordre des trames : haute d'abord (`tff`, la règle en 576i/1080i DVB) ou basse d'abord. */
export type TFieldOrder = "tff" | "bff";
/** Qui dit qu'une nouvelle image est là : le navigateur (`rvfc`) ou la comparaison des pixels. */
export type TFrameClock = "rvfc" | "pixels";
/**
 * L'horloge en service : les deux ci-dessus, ou `ticks` — ni le navigateur ni
 * la comparaison de pixels ne voient passer les images alors qu'elles
 * changent : chaque rafraîchissement est pris pour une image (repli, en `bob`).
 */
export type TActiveClock = TFrameClock | "ticks";

/** Réglages de {@link deinterlace} ; tous facultatifs. */
export interface IDeinterlaceOptions {
  /** Défaut `tff`. */
  readonly fieldOrder?: TFieldOrder | undefined;
  /** Défaut `bwdif`. */
  readonly algorithm?: TDeinterlaceAlgorithm | undefined;
  /**
   * bwdif exact, avec l'image suivante : l'image prend une image (40 ms) de
   * retard sur le son. `false` : aucun retard, la 2e trame de chaque image est
   * alors moins bien reconstruite (mesuré). Défaut `true`.
   */
  readonly lookahead?: boolean | undefined;
  /** Désentrelace aussi la chrominance (4:2:0 entrelacé). Défaut `true`. */
  readonly chroma?: boolean | undefined;
  /** Force l'horloge d'images (essais). Défaut : `rvfc` s'il existe et se déclenche. */
  readonly clock?: TFrameClock | undefined;
  /** Descend d'un cran si l'affichage ne suit pas (50 → 25 sorties/s → `blend`). Défaut `true`. */
  readonly adaptive?: boolean | undefined;
  /** Force WebGL 1 (essais, pilote WebGL 2 défaillant). */
  readonly webgl1?: boolean | undefined;
  /**
   * Appelé une fois, quand le GPU ne peut pas suivre la vidéo : `"black"`
   * (5 s sans image allumée — le navigateur ne lui livre pas l'image, iOS) ou
   * `"frozen"` (2 s de lecture sans image neuve — Chrome sur un flux PAFF).
   * À l'appelant de masquer le canvas et d'appeler `stop()`.
   */
  readonly onFailure?: ((why: TDeinterlaceFailure) => void) | undefined;
}

/** Ce que le désentrelacement a fait — de quoi nourrir un panneau de diagnostic. */
export interface IDeinterlaceStatus {
  /** Images envoyées au GPU. */
  readonly frames: number;
  /** Une image non noire a été lue en sortie du GPU. */
  readonly lit: boolean;
  /** Dernière erreur (exception, ou code WebGL après l'envoi de l'image). */
  readonly error: string | null;
  /** Sorties dessinées (deux par image à pleine cadence). */
  readonly fields: number;
  /** Images de la vidéo que la boucle n'a pas vues passer (d'après `presentedFrames`). */
  readonly skipped: number;
  /** Algorithme réellement appliqué (après repli éventuel). */
  readonly algorithm: TDeinterlaceAlgorithm;
  /** Sorties par image : 2 (50 Hz) ou 1 (25 Hz). */
  readonly outputsPerFrame: 1 | 2;
  /** L'ordre des trames en service. */
  readonly fieldOrder: TFieldOrder;
  /** La version de WebGL obtenue. */
  readonly api: "webgl2" | "webgl1";
  /** Ce qui dit quelle image est neuve. */
  readonly clock: TActiveClock;
  /** L'image suivante est-elle attendue (une image de retard) ? */
  readonly lookahead: boolean;
  /** La chrominance entrelacée est-elle désentrelacée elle aussi ? */
  readonly chroma: boolean;
  /** Taille de la source, en pixels. */
  readonly width: number;
  /** Hauteur de la source, en pixels. */
  readonly height: number;
  /** Cadence mesurée de la source, en images/s (0 tant qu'inconnue). */
  readonly fps: number;
  /** Temps processeur moyen d'une passe (envoi + dessin), en ms. */
  readonly cpuMs: number;
  /** Pertes de contexte WebGL subies (et restaurées). */
  readonly lost: number;
  /** Mode « demi-image » (flux PAFF : une trame fraîche par image reçue). */
  readonly half: boolean;
  /** Demi-image : parité de la dernière trame fraîche (0 haute, 1 basse), `null` hors de ce mode. */
  readonly fresh: 0 | 1 | null;
  /** Demi-image : images dont la trame fraîche n'a pas pu être mesurée (alternance supposée). */
  readonly undecided: number;
}

/**
 * Pourquoi le désentrelacement rend la main à la vidéo : `black`, aucune image
 * allumée n'est sortie du GPU (le navigateur ne lui livre pas l'image) ;
 * `frozen`, la lecture avance sans image neuve.
 */
export type TDeinterlaceFailure = "black" | "frozen";

/** Un désentrelacement en cours, rendu par {@link deinterlace}. */
export interface IDeinterlaceHandle {
  /** Arrête la boucle et libère les ressources WebGL ; le canvas garde sa dernière image. */
  stop: () => void;
  /** L'état courant (un nouvel objet à chaque appel). */
  status: () => IDeinterlaceStatus;
  /** Inverse l'ordre des trames à chaud (mouvement qui « tremble » d'avant en arrière = mauvais ordre). */
  setFieldOrder: (order: TFieldOrder) => void;
}

// ───────────────────────────── Logique pure ─────────────────────────────

/**
 * Coefficients de bwdif (ffmpeg, bwdifdsp.c — `coef_lf`/`coef_hf` : BBC
 * PH-2071, Weston 3 Field Deinterlacer ; `coef_sp` : spatial seul), en
 * virgule fixe 13 bits (`>> 13`).
 */
export const BWDIF = {
  lf: [4309, 213],
  hf: [5570, 3801, 1016],
  sp: [5077, 981],
  shift: 13,
} as const;

/**
 * Parité (0 = paires/haute, 1 = impaires/basse) des lignes GARDÉES pour la
 * 1re ou la 2e sortie d'une image. ffmpeg (yadif_common.c) :
 * `filter(…, parity = tff ^ !is_second, tff)`, les lignes `(y ^ parity) & 1`
 * étant interpolées.
 */
export function keptParity(order: TFieldOrder, second: boolean): 0 | 1 {
  const tff = order === "tff";
  return tff === second ? 1 : 0;
}

/**
 * Quelle sortie montrer `elapsedMs` après l'arrivée d'une image : la 2e dès
 * le rafraîchissement le plus proche de la demi-période (20 ms à 25 i/s).
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function fieldDue(
  elapsedMs: number,
  halfPeriodMs: number,
  refreshMs: number,
): 0 | 1 {
  return elapsedMs >= halfPeriodMs - refreshMs / 2 ? 1 : 0;
}

/**
 * Saut de l'horloge média (changement de source, déplacement, retour arrière) : l'image précédente n'est plus la voisine.
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function isDiscontinuity(
  previous: number,
  current: number,
  period: number,
): boolean {
  return current < previous || current - previous > 4 * period;
}

/**
 * Un cran de qualité : l'algorithme, et le nombre de sorties par image.
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export interface IDeinterlaceLevel {
  /** L'algorithme. */
  readonly algorithm: TDeinterlaceAlgorithm;
  /** Sorties par image : 2 (une par trame) ou 1. */
  readonly outputsPerFrame: 1 | 2;
}

/**
 * `blend` mélange les deux trames : une seule sortie par image a un sens.
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function levelFor(algorithm: TDeinterlaceAlgorithm): IDeinterlaceLevel {
  return { algorithm, outputsPerFrame: algorithm === "blend" ? 1 : 2 };
}

/**
 * Le cran à tenir, d'après l'intervalle moyen entre deux rafraîchissements :
 * - deux sorties par image tant que l'intervalle moyen reste ≤ 0,8 × la
 *   période d'une image (32 ms à 25 i/s : un écran à 50 ou 60 Hz passe, un
 *   affichage tombé à 30 Hz non) → sinon une sortie par image, même algorithme ;
 * - au-delà de 1,5 × la période (moins de deux rafraîchissements pour trois
 *   images) → `blend` (3 lectures de texture par pixel).
 * Ne remonte jamais (pas d'oscillation).
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function degrade(
  level: IDeinterlaceLevel,
  meanRefreshMs: number,
  periodMs: number,
): IDeinterlaceLevel {
  if (level.outputsPerFrame === 2 && meanRefreshMs > 0.8 * periodMs)
    return { algorithm: level.algorithm, outputsPerFrame: 1 };
  if (
    level.outputsPerFrame === 1 &&
    level.algorithm !== "blend" &&
    meanRefreshMs > 1.5 * periodMs
  )
    return { algorithm: "blend", outputsPerFrame: 1 };
  return level;
}

/**
 * Coefficients de luminance (R, V, B) : BT.709 pour la HD, BT.601 pour la SD
 * — la matrice que le flux annonce (ou sous-entend) selon sa définition.
 */
export function lumaCoefficients(
  height: number,
): readonly [number, number, number] {
  return height >= 720 ? [0.2126, 0.7152, 0.0722] : [0.299, 0.587, 0.114];
}

/**
 * Horloge d'images : `rvfc` s'il existe ; `pixels` s'il n'a rien dit alors
 * que la vidéo a avancé de 0,5 s — au démarrage (`advancedS`) ou en cours de
 * route (`silentS` : avance de la vidéo depuis son dernier rappel).
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function chooseClock(
  hasRvfc: boolean,
  rvfcCalls: number,
  advancedS: number,
  forced?: TFrameClock,
  silentS = 0,
): TFrameClock {
  if (forced !== undefined)
    return forced === "rvfc" && !hasRvfc ? "pixels" : forced;
  if (!hasRvfc) return "pixels";
  if (silentS > 0.5) return "pixels";
  return rvfcCalls === 0 && advancedS > 0.5 ? "pixels" : "rvfc";
}

/**
 * Mode « demi-image ». Un flux PAFF (H.264 : chaque trame est une image codée
 * à part) ré-emballé une trame par échantillon arrive à ~50 « images »/s, dont
 * chacune ne renouvelle qu'UNE trame — l'autre est celle de l'image d'avant.
 * On y entre au-dessus de 37 images/s mesurées, on en sort sous 31 (hystérésis :
 * un flux à 25 i/s n'y entre jamais, un flux à 50 n'en sort pas sur un à-coup).
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function isHalfFrame(fps: number, current: boolean): boolean {
  return fps > (current ? 31 : 37);
}

/**
 * Quelle trame d'une demi-image est FRAÎCHE ? `even` et `odd` mesurent ce qui
 * a changé depuis l'image d'avant sur les lignes paires et impaires : la
 * trame fraîche a changé, l'autre non (rapport d'au moins 4). Si la mesure
 * hésite (scène fixe, image sautée), on poursuit l'alternance : la parité
 * opposée à la précédente après un nombre impair d'images (`step`), la même
 * après un nombre pair ; sans précédente, la 1re trame de l'ordre annoncé.
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function freshParity(
  even: number,
  odd: number,
  previous: 0 | 1 | null,
  order: TFieldOrder,
  step = 1,
): { parity: 0 | 1; decided: boolean } {
  if (even > 0 && even >= 4 * odd) return { parity: 0, decided: true };
  if (odd > 0 && odd >= 4 * even) return { parity: 1, decided: true };
  if (previous === null)
    return { parity: keptParity(order, false), decided: false };
  const same = step % 2 === 0;
  return { parity: same ? previous : previous === 0 ? 1 : 0, decided: false };
}

/**
 * bwdif de RÉFÉRENCE, en entiers, identique au C de ffmpeg (`filter_line`,
 * `filter_edge`, `filter_intra` de bwdifdsp.c et le choix des lignes de
 * vf_bwdif.c) : sur un plan 8 bits, mêmes octets que
 * `ffmpeg -vf bwdif=mode=send_field:deint=all` pour les deux ordres de trames
 * (rejoué contre ffmpeg 9.0.1 le 2026-12-06, hors des tests du paquet, qui
 * n'exigent pas ffmpeg). Sert d'étalon au shader et aux tests ; n'est pas
 * utilisé à l'exécution.
 *
 * @param prev - image précédente (canaux entrelacés, `channels` octets/pixel)
 * @param cur - image courante
 * @param next - image suivante (passer `cur` pour le mode sans attente)
 * @param keep - parité des lignes gardées (cf `keptParity`)
 * @param second - 2e sortie de l'image (prev2 = cur, next2 = next), sinon 1re (prev2 = prev, next2 = cur)
 * @param intra - interpolation dans la trame seule (pas de voisines temporelles)
 */
export function bwdifReference(
  prev: Uint8Array | Uint8ClampedArray,
  cur: Uint8Array | Uint8ClampedArray,
  next: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: number,
  keep: 0 | 1,
  second: boolean,
  intra = false,
): Uint8Array {
  const out = new Uint8Array(width * height * channels);
  const stride = width * channels;
  const prev2 = second ? cur : prev;
  const next2 = second ? next : cur;
  // 2e sortie sans image suivante : prev2 = next2 = cur, la différence temporelle 0 serait
  // toujours nulle. On y ajoute celle des mêmes lignes, une image plus tôt.
  const causal = second && next === cur;
  const [lf0, lf1] = BWDIF.lf;
  const [hf0, hf1, hf2] = BWDIF.hf;
  const [sp0, sp1] = BWDIF.sp;
  const clip = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
  /** Un échantillon ; hors du tampon (image trop courte pour sa taille annoncée), 0. */
  const px = (plane: Uint8Array | Uint8ClampedArray, i: number): number =>
    plane[i] ?? 0;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    if ((y & 1) === keep) {
      out.set(cur.subarray(row, row + stride), row);
      continue;
    }
    const prefs = y + 1 < height ? stride : -stride;
    const mrefs = y > 0 ? -stride : stride;
    const prefs3 = y + 3 < height ? 3 * stride : -stride;
    const mrefs3 = y > 2 ? -3 * stride : stride;
    const edge = y < 4 || y + 5 > height;
    const spat = !(y < 2 || y + 3 > height);
    for (let i = row; i < row + stride; i++) {
      const c = px(cur, i + mrefs);
      const e = px(cur, i + prefs);
      const c3 = px(cur, i + mrefs3);
      const e3 = px(cur, i + prefs3);
      const spatial = (sp0 * (c + e) - sp1 * (c3 + e3)) >> BWDIF.shift;
      if (intra) {
        out[i] = clip(spatial);
        continue;
      }
      const p0 = px(prev2, i);
      const n0 = px(next2, i);
      const d = (p0 + n0) >> 1;
      const td0 = Math.abs(p0 - n0);
      const td1 =
        (Math.abs(px(prev, i + mrefs) - c) +
          Math.abs(px(prev, i + prefs) - e)) >>
        1;
      const td2 =
        (Math.abs(px(next, i + mrefs) - c) +
          Math.abs(px(next, i + prefs) - e)) >>
        1;
      let diff = Math.max(td0 >> 1, td1, td2);
      if (causal)
        diff = Math.max(diff, Math.abs(px(prev, i) - px(cur, i)) >> 1);
      if (diff === 0) {
        out[i] = d;
        continue;
      }
      let interpol: number;
      const s2 = 2 * stride;
      if (!edge || spat) {
        const b = ((px(prev2, i - s2) + px(next2, i - s2)) >> 1) - c;
        const f = ((px(prev2, i + s2) + px(next2, i + s2)) >> 1) - e;
        const dc = d - c;
        const de = d - e;
        const max = Math.max(de, dc, Math.min(b, f));
        const min = Math.min(de, dc, Math.max(b, f));
        diff = Math.max(diff, min, -max);
      }
      if (edge) interpol = (c + e) >> 1;
      else if (Math.abs(c - e) > td0) {
        const s4 = 4 * stride;
        const high =
          (hf0 * (p0 + n0) -
            hf1 *
              (px(prev2, i - s2) +
                px(next2, i - s2) +
                px(prev2, i + s2) +
                px(next2, i + s2)) +
            hf2 *
              (px(prev2, i - s4) +
                px(next2, i - s4) +
                px(prev2, i + s4) +
                px(next2, i + s4))) >>
          2;
        interpol = (high + lf0 * (c + e) - lf1 * (c3 + e3)) >> BWDIF.shift;
      } else interpol = spatial;
      if (interpol > d + diff) interpol = d + diff;
      else if (interpol < d - diff) interpol = d - diff;
      out[i] = clip(interpol);
    }
  }
  return out;
}

// ─────────────────────────────── Shaders ───────────────────────────────

const UNIT = 1 << BWDIF.shift;
const k = (n: number) => n.toFixed(1);

/**
 * Les deux dialectes : GLSL ES 3.00 (WebGL 2 : `texelFetch`, lecture d'un
 * texel EXACT, `highp` garanti) et GLSL ES 1.00 (WebGL 1 : `texture2D` au
 * centre du texel, filtrage NEAREST). `rd` rend des ENTIERS 0..255 : tout le
 * calcul se fait comme dans le C de ffmpeg (`floor` = `>>`) : un flottant
 * 32 bits porte ces entiers exactement, le shader rend donc ce que rend
 * {@link bwdifReference} sur les mêmes valeurs (à constater dans un
 * navigateur : aucun test du paquet n'exécute le shader).
 */
const head = (gl2: boolean) =>
  gl2
    ? `#version 300 es
precision highp float;
out vec4 o_color;
#define OUT o_color
vec3 rd(sampler2D s, float x, float y) { return floor(texelFetch(s, ivec2(int(x), int(y)), 0).rgb * 255.0 + 0.5); }
`
    : `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
#define OUT gl_FragColor
uniform vec2 u_inv;
vec3 rd(sampler2D s, float x, float y) { return floor(texture2D(s, (vec2(x, y) + 0.5) * u_inv).rgb * 255.0 + 0.5); }
`;

const vertex = (gl2: boolean) =>
  gl2
    ? `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`
    : `attribute vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

/**
 * Une sortie. Le canvas est à la taille de la source : `gl_FragCoord` donne
 * la colonne et (retournée : la ligne 0 de la texture est le HAUT de l'image,
 * `UNPACK_FLIP_Y_WEBGL` restant à `false`) la ligne de la source.
 * `u_mode` : 0 bwdif · 1 dans la trame · 2 mélange.
 *
 * `filt` est le bwdif d'une rangée manquante, à un pas vertical `s` :
 * - s = 1, `full` : les LIGNES de l'image (filter_line / filter_edge / filter_intra) ;
 * - s = 2 : les rangées de CHROMINANCE. En 4:2:0 entrelacé, une rangée de
 *   chrominance sur deux appartient à l'autre trame ; le navigateur les étale
 *   comme si l'image était progressive (constaté dans Chrome : la rangée j
 *   colore les lignes 2j et 2j+1). On refait donc sur la chrominance ce que
 *   ffmpeg fait sur les plans U et V — ici par la variante courte de bwdif
 *   (filter_edge sans contrôle spatial : 8 lectures) — puis on recompose
 *   luminance et chrominance (`u_k` : coefficients de luminance BT.601 ou BT.709).
 */
const fragment = (gl2: boolean) => `${head(gl2)}
uniform sampler2D u_p, u_c, u_n, u_p2, u_n2;
uniform vec2 u_size;
uniform float u_keep;
uniform float u_mode;
uniform float u_causal;
uniform float u_chroma;
uniform vec3 u_k;
vec3 filt(float x, float j, float s, float n, bool full) {
  float jp1 = j + 1.0 < n ? j + 1.0 : j - 1.0;
  float jm1 = j > 0.0 ? j - 1.0 : j + 1.0;
  vec3 c = rd(u_c, x, jm1 * s);
  vec3 e = rd(u_c, x, jp1 * s);
  vec3 far = vec3(0.0);
  vec3 sp = floor((c + e) * 0.5);
  if (full) {
    float jp3 = j + 3.0 < n ? j + 3.0 : j - 1.0;
    float jm3 = j > 2.0 ? j - 3.0 : j + 1.0;
    far = rd(u_c, x, jm3 * s) + rd(u_c, x, jp3 * s);
    sp = floor((${k(BWDIF.sp[0])} * (c + e) - ${k(BWDIF.sp[1])} * far) / ${k(UNIT)});
  }
  if (u_mode > 0.5) return sp;
  float y = j * s;
  vec3 p0 = rd(u_p2, x, y);
  vec3 n0 = rd(u_n2, x, y);
  vec3 d = floor((p0 + n0) * 0.5);
  vec3 td0 = abs(p0 - n0);
  vec3 td1 = floor((abs(rd(u_p, x, jm1 * s) - c) + abs(rd(u_p, x, jp1 * s) - e)) * 0.5);
  vec3 td2 = floor((abs(rd(u_n, x, jm1 * s) - c) + abs(rd(u_n, x, jp1 * s) - e)) * 0.5);
  vec3 diff = max(max(floor(td0 * 0.5), td1), td2);
  if (u_causal > 0.5) diff = max(diff, floor(abs(rd(u_p, x, y) - p0) * 0.5));
  // ffmpeg : if (!diff) dst = d — rien ne bouge : tissage pur, sans contrôle spatial.
  vec3 still = vec3(equal(diff, vec3(0.0)));
  bool edge = !full || j < 4.0 || j + 5.0 > n;
  vec3 w2 = vec3(0.0);
  if (full && (!edge || !(j < 2.0 || j + 3.0 > n))) {
    vec3 up = rd(u_p2, x, y - 2.0 * s) + rd(u_n2, x, y - 2.0 * s);
    vec3 dn = rd(u_p2, x, y + 2.0 * s) + rd(u_n2, x, y + 2.0 * s);
    w2 = up + dn;
    vec3 b = floor(up * 0.5) - c;
    vec3 f = floor(dn * 0.5) - e;
    vec3 dc = d - c;
    vec3 de = d - e;
    vec3 mx = max(max(de, dc), min(b, f));
    vec3 mn = min(min(de, dc), max(b, f));
    diff = max(max(diff, mn), -mx);
  }
  vec3 interpol;
  if (edge) {
    interpol = floor((c + e) * 0.5);
  } else {
    vec3 w4 = rd(u_p2, x, y - 4.0 * s) + rd(u_n2, x, y - 4.0 * s) + rd(u_p2, x, y + 4.0 * s) + rd(u_n2, x, y + 4.0 * s);
    vec3 hf = floor((floor((${k(BWDIF.hf[0])} * (p0 + n0) - ${k(BWDIF.hf[1])} * w2 + ${k(BWDIF.hf[2])} * w4) * 0.25)
      + ${k(BWDIF.lf[0])} * (c + e) - ${k(BWDIF.lf[1])} * far) / ${k(UNIT)});
    interpol = mix(sp, hf, vec3(greaterThan(abs(c - e), td0)));
  }
  return mix(clamp(interpol, d - diff, d + diff), d, still);
}
void main() {
  float x = floor(gl_FragCoord.x);
  float h = u_size.y;
  float y = h - 1.0 - floor(gl_FragCoord.y);
  vec3 o;
  if (u_mode > 1.5) {
    o = rd(u_c, x, y) * 0.5 + (rd(u_c, x, max(y - 1.0, 0.0)) + rd(u_c, x, min(y + 1.0, h - 1.0))) * 0.25;
  } else {
    float j = floor(y * 0.5);
    bool lk = mod(y, 2.0) == u_keep;
    bool ck = u_chroma < 0.5 || mod(j, 2.0) == u_keep;
    vec3 here = lk || ck ? rd(u_c, x, y) : vec3(0.0);
    o = lk ? here : filt(x, y, 1.0, h, true);
    if (!ck || (!lk && u_chroma > 0.5)) {
      vec3 chr = ck ? here : filt(x, j, 2.0, floor(h * 0.5), false);
      float luma = dot(o, u_k);
      float r = luma + chr.r - dot(chr, u_k);
      float b = luma + chr.b - dot(chr, u_k);
      o = vec3(r, (luma - u_k.r * r - u_k.b * b) / u_k.g, b);
    }
  }
  OUT = vec4(clamp(o, 0.0, 255.0) / 255.0, 1.0);
}`;

/** Côté de la grille de comparaison (horloge `pixels`) : GRID² cases, 4 points lus par case. */
const GRID = 64;

/**
 * Deux images sont-elles la même, et sur quelles lignes diffèrent-elles ?
 * Chaque case lit 4 points, 2 sur des lignes paires et 2 sur des impaires :
 * - bleu : un écart quelconque, au niveau près (l'image est-elle neuve ?) ;
 * - rouge (paires) et vert (impaires) : l'écart de LUMINANCE au-delà de 3
 *   niveaux. La luminance, parce que la chrominance 4:2:0 est partagée entre
 *   les lignes des deux trames ; le seuil, pour ignorer le bruit de décodage.
 */
const fragmentDiff = (gl2: boolean) => `${head(gl2)}
uniform sampler2D u_a, u_b;
uniform vec2 u_size;
float any;
float differs(vec2 q, float parity) {
  float y = floor(q.y * 0.5) * 2.0 + parity;
  vec3 v = rd(u_a, q.x, y) - rd(u_b, q.x, y);
  any = max(any, max(abs(v.r), max(abs(v.g), abs(v.b))));
  return max(abs(dot(v, vec3(0.299, 0.587, 0.114))) - 3.0, 0.0);
}
void main() {
  vec2 cell = u_size / ${GRID}.0;
  vec2 o = floor(gl_FragCoord.xy) * cell;
  any = 0.0;
  float even = max(differs(floor(o + cell * vec2(0.125, 0.375)), 0.0), differs(floor(o + cell * vec2(0.875, 0.625)), 0.0));
  float odd = max(differs(floor(o + cell * vec2(0.625, 0.125)), 1.0), differs(floor(o + cell * vec2(0.375, 0.875)), 1.0));
  OUT = vec4(even / 255.0, odd / 255.0, any > 0.5 ? 1.0 : 0.0, 1.0);
}`;

// ─────────────────────────────── Rendu GL ───────────────────────────────

/** Un contexte WebGL, 1 ou 2 : celui que reçoit `createRenderer`. */
export type TGl = WebGLRenderingContext | WebGL2RenderingContext;

/** Les sources que `texImage2D` accepte (une `<video>` en service ; des images figées aux essais). */
export type TFrameSource =
  HTMLVideoElement | HTMLCanvasElement | ImageData | ImageBitmap;

/** Le rendu, sans horloge : des images qu'on pousse, des sorties qu'on dessine. */
export interface IDeinterlaceRenderer {
  /** La version de WebGL obtenue. */
  readonly api: "webgl2" | "webgl1";
  /** Taille de la source : (ré)alloue, et oublie les images déjà poussées. */
  readonly resize: (width: number, height: number) => void;
  /** Envoie une image dans la texture de réserve. `check` : relit le code d'erreur WebGL (coûteux). */
  readonly upload: (source: TFrameSource, check: boolean) => string | null;
  /**
   * Taille RÉELLE de l'image de réserve ; `[0, 0]` : elle est arrivée vide ;
   * `null` : mesure impossible ici. Ce n'est pas forcément
   * `videoWidth × videoHeight` : pour des pixels non carrés, Chrome annonce
   * 1024 × 576 et livre à WebGL les 720 × 576 codés (constaté sur un flux SD 16:9).
   * WebGL ne sait pas interroger la taille d'une texture : on la borne en
   * relisant des pixels (hors de l'image, rien n'est écrit).
   */
  readonly measure: () => readonly [number, number] | null;
  /** L'image de réserve diffère-t-elle de la dernière validée ? (horloge `pixels`) */
  readonly differs: () => boolean;
  /**
   * Ce qui sépare l'image de réserve de la dernière validée : écart de
   * luminance cumulé sur les lignes paires, sur les lignes impaires, et nombre
   * de cases où un pixel diffère (0 : c'est la même image).
   */
  readonly compare: () => readonly [number, number, number];
  /** Valide l'image de réserve : elle devient la plus récente. */
  readonly commit: () => void;
  /** Nombre d'images consécutives en mémoire (0 à 3). */
  readonly depth: number;
  /** L'image précédente n'est plus la voisine : ne garder que la plus récente. */
  readonly cut: () => void;
  /** Dessine une sortie de l'image `age` (0 = la plus récente, 1 = celle d'avant). */
  readonly draw: (
    algorithm: TDeinterlaceAlgorithm,
    age: 0 | 1,
    second: boolean,
    order: TFieldOrder,
    chroma?: boolean,
    /** Parité des lignes gardées, si elle ne découle pas de l'ordre (mode demi-image). */
    keep?: 0 | 1,
  ) => void;
  /** Y a-t-il un pixel allumé parmi 5 blocs relus dans la sortie ? */
  readonly lit: () => boolean;
  /**
   * Empreinte de la sortie qui vient d'être dessinée (5 lignes entières
   * relues) : deux empreintes égales à des instants différents = image
   * réellement inchangée. Indépendante de la comparaison GPU (`compare`).
   */
  readonly signature: () => number;
  /** Rend les ressources WebGL ; le canvas garde sa dernière image. */
  readonly dispose: () => void;
}

const QUAD = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);

function build(gl: TGl, vs: string, fs: string): WebGLProgram | null {
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (s === null) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const v = compile(gl.VERTEX_SHADER, vs);
  const f = compile(gl.FRAGMENT_SHADER, fs);
  const program = gl.createProgram();
  if (v === null || f === null) return null;
  gl.attachShader(program, v);
  gl.attachShader(program, f);
  gl.bindAttribLocation(program, 0, "p");
  gl.linkProgram(program);
  // Liés au programme, ils vivent tant que lui : la suppression est différée.
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

/**
 * Monte les ressources GL (programmes, 4 textures, grille de comparaison).
 *
 * @returns `null` si un shader ne compile pas ou si le contexte est perdu
 */
export function createRenderer(
  gl: TGl,
  gl2: boolean,
): IDeinterlaceRenderer | null {
  const main = build(gl, vertex(gl2), fragment(gl2));
  const diff = build(gl, vertex(gl2), fragmentDiff(gl2));
  if (main === null || diff === null) return null;

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  // Valeurs initiales de la spécification, posées explicitement : pas de
  // retournement (ligne 0 = haut), pas de prémultiplication (vidéo opaque),
  // conversion de couleur du navigateur (vers `unpackColorSpace`, sRGB comme
  // le tampon de dessin : une seule conversion YUV → RGB, aucune en sortie).
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(
    gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,
    gl.BROWSER_DEFAULT_WEBGL,
  );

  const texture = () => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    // NEAREST : une lecture = UNE ligne de la source, jamais un mélange de deux
    // trames. CLAMP + pas de mipmap : exigés en WebGL 1 pour une taille quelconque.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  /** [0..2] : de la plus ancienne à la plus récente ; [3] : la réserve, où arrive l'envoi. */
  type TTexture = ReturnType<typeof texture>;
  let ring: [TTexture, TTexture, TTexture, TTexture] = [
    texture(),
    texture(),
    texture(),
    texture(),
  ];
  let depth = 0;
  let width = 0;
  let height = 0;

  // Grille de comparaison : une petite cible hors écran, relue en entier.
  const grid = texture();
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    GRID,
    GRID,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );
  const target = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    grid,
    0,
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const cells = new Uint8Array(GRID * GRID * 4);
  const probe = new Uint8Array(4 * 4 * 4);

  const uniforms = (program: WebGLProgram, names: readonly string[]) =>
    names.map((n) => gl.getUniformLocation(program, n));
  const [
    uP,
    uC,
    uN,
    uP2,
    uN2,
    uSize,
    uKeep,
    uMode,
    uCausal,
    uInv,
    uChroma,
    uK,
  ] = uniforms(main, [
    "u_p",
    "u_c",
    "u_n",
    "u_p2",
    "u_n2",
    "u_size",
    "u_keep",
    "u_mode",
    "u_causal",
    "u_inv",
    "u_chroma",
    "u_k",
  ]);
  const [dA, dB, dSize, dInv] = uniforms(diff, [
    "u_a",
    "u_b",
    "u_size",
    "u_inv",
  ]);

  const bind = (unit: number, t: WebGLTexture | null | undefined) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t ?? null);
  };

  return {
    api: gl2 ? "webgl2" : "webgl1",
    get depth() {
      return depth;
    },
    resize(w, h) {
      width = w;
      height = h;
      depth = 0;
      gl.viewport(0, 0, w, h);
    },
    upload(source, check) {
      bind(3, ring[3]);
      // RGBA / UNSIGNED_BYTE : acceptée par tout WebGL pour une vidéo, et la
      // seule dont une texture soit garantie lisible une fois attachée à un
      // tampon hors écran (`measure`). La taille est celle de l'image livrée.
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        source,
      );
      if (!check) return null;
      const code = gl.getError();
      return code === gl.NO_ERROR ? null : `WebGL ${code}`;
    },
    measure() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        ring[3],
        0,
      );
      let size: readonly [number, number] | null = null;
      if (
        gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
      ) {
        // Dans l'image, l'alpha lu vaut 255 (vidéo opaque) ; dehors, l'octet reste à 0.
        const inside = (x: number, y: number) => {
          probe[3] = 0;
          gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, probe);
          return probe[3] !== 0;
        };
        const extent = (at: (i: number) => boolean) => {
          if (!at(0)) return 0;
          let lo = 0;
          const max: unknown = gl.getParameter(gl.MAX_TEXTURE_SIZE);
          // Contexte perdu : `null`.
          let hi = typeof max === "number" ? max : 0;
          while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (at(mid)) lo = mid;
            else hi = mid;
          }
          return lo + 1;
        };
        // La taille connue tient-elle toujours ? 4 pixels suffisent à le dire.
        if (
          inside(width - 1, height - 1) &&
          !inside(width, 0) &&
          !inside(0, height)
        )
          size = [width, height];
        else {
          const w = extent((i) => inside(i, 0));
          size = [w, w > 0 ? extent((i) => inside(0, i)) : 0];
        }
      }
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        grid,
        0,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return size;
    },
    differs() {
      return this.compare()[2] > 0;
    },
    compare() {
      if (depth === 0) return [0, 0, 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.viewport(0, 0, GRID, GRID);
      gl.useProgram(diff);
      bind(0, ring[3]);
      bind(1, ring[2]);
      gl.uniform1i(dA ?? null, 0);
      gl.uniform1i(dB ?? null, 1);
      gl.uniform2f(dSize ?? null, width, height);
      if (!gl2) gl.uniform2f(dInv ?? null, 1 / width, 1 / height);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.readPixels(0, 0, GRID, GRID, gl.RGBA, gl.UNSIGNED_BYTE, cells);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      let even = 0;
      let odd = 0;
      let changed = 0;
      for (let i = 0; i < cells.length; i += 4) {
        even += cells[i] ?? 0;
        odd += cells[i + 1] ?? 0;
        if (cells[i + 2] !== 0) changed++;
      }
      return [even, odd, changed];
    },
    commit() {
      const [a, b, c, d] = ring;
      ring = [b, c, d, a];
      depth = Math.min(depth + 1, 3);
    },
    cut() {
      depth = Math.min(depth, 1);
    },
    draw(algorithm, age, second, order, chroma = true, keep) {
      // ring[2] est la plus récente : l'image dessinée, sa précédente, sa suivante.
      const cur = 2 - age;
      const hasPrev = depth > age + 1;
      const hasNext = age === 1;
      const prev = hasPrev ? cur - 1 : cur;
      const next = hasNext ? cur + 1 : cur;
      const mode =
        algorithm === "blend" ? 2 : algorithm === "bob" || !hasPrev ? 1 : 0;
      gl.useProgram(main);
      bind(0, ring[prev]);
      bind(1, ring[cur]);
      bind(2, ring[next]);
      gl.uniform1i(uP ?? null, 0);
      gl.uniform1i(uC ?? null, 1);
      gl.uniform1i(uN ?? null, 2);
      // bwdifdsp.c : prev2 = parity ? prev : cur ; next2 = parity ? cur : next,
      // parity valant 1 pour la 1re sortie de l'image.
      gl.uniform1i(uP2 ?? null, second ? 1 : 0);
      gl.uniform1i(uN2 ?? null, second ? 2 : 1);
      gl.uniform2f(uSize ?? null, width, height);
      if (!gl2) gl.uniform2f(uInv ?? null, 1 / width, 1 / height);
      gl.uniform1f(uKeep ?? null, keep ?? keptParity(order, second));
      gl.uniform1f(uMode ?? null, mode);
      gl.uniform1f(uCausal ?? null, second && !hasNext ? 1 : 0);
      gl.uniform1f(uChroma ?? null, chroma ? 1 : 0);
      const [kr, kg, kb] = lumaCoefficients(height);
      gl.uniform3f(uK ?? null, kr, kg, kb);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    signature() {
      const row = new Uint8Array(width * 4);
      // FNV-1a 32 bits.
      let hash = 0x811c9dc5;
      for (const fy of [0.12, 0.31, 0.5, 0.69, 0.88]) {
        gl.readPixels(
          0,
          Math.floor(height * fy),
          width,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          row,
        );
        for (const byte of row) hash = Math.imul(hash ^ byte, 0x01000193);
      }
      return hash >>> 0;
    },
    lit() {
      // Centre et quatre quarts : un plan sombre au centre ne suffit pas à conclure « noir ».
      for (const [fx, fy] of [
        [0.5, 0.5],
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ] as const) {
        gl.readPixels(
          Math.floor(width * fx) - 2,
          Math.floor(height * fy) - 2,
          4,
          4,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          probe,
        );
        if (probe.some((b, i) => i % 4 !== 3 && b > 8)) return true;
      }
      return false;
    },
    dispose() {
      // Détacher avant de supprimer : un objet encore lié ou en service ne serait que marqué.
      gl.useProgram(null);
      for (let unit = 0; unit < 4; unit++) bind(unit, null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      for (const t of ring) gl.deleteTexture(t);
      gl.deleteTexture(grid);
      gl.deleteFramebuffer(target);
      gl.deleteBuffer(quad);
      gl.deleteProgram(main);
      gl.deleteProgram(diff);
    },
  };
}

// ─────────────────────────────── Pilote ───────────────────────────────

const CONTEXT: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
};

/** Période par défaut : 25 images/s (576i/1080i « 50 Hz »). */
const PERIOD_S = 0.04;
/** Garde-fou : la vidéo avance de 5 s sans qu'aucune image allumée ne sorte du GPU. */
const BLACK_AFTER_S = 5;
/**
 * Garde-fou GEL : la vidéo avance (horloge, son) mais aucune image neuve
 * n'arrive au GPU depuis 2 s — constaté dans Chrome et Brave sur un flux
 * codé en PAFF : l'image du canvas restait figée. On rend la main à la vidéo.
 */
const STALL_AFTER_S = 2;
/** Premières images d'une source dont on relit le code d'erreur et la taille. */
const CHECKS = 10;
/** Ce qui peut changer l'image ou la lecture d'une vidéo en pause. */
const WAKE_EVENTS = [
  "play",
  "playing",
  "seeked",
  "loadeddata",
  "emptied",
  "resize",
] as const;
/** Fenêtre de mesure du repli adaptatif. */
const WINDOW_MS = 3000;

/**
 * Branche le désentrelacement d'une vidéo sur un canvas.
 *
 * @param video - la vidéo à lire (même origine : sinon WebGL refuse la texture)
 * @param canvas - le canvas qui la remplace à l'écran
 * @param options - ordre des trames, algorithme, image suivante, et
 *   `onFailure` (le GPU ne suit pas : masquer le canvas, appeler `stop()`)
 * @returns de quoi l'arrêter et lire son état, ou `null` si WebGL est
 *   indisponible (la vidéo reste alors affichée telle quelle)
 */
export function deinterlace(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  options: IDeinterlaceOptions = {},
): IDeinterlaceHandle | null {
  const { onFailure } = options;
  const gl2ctx =
    options.webgl1 === true ? null : canvas.getContext("webgl2", CONTEXT);
  const gl: TGl | null = gl2ctx ?? canvas.getContext("webgl", CONTEXT);
  if (gl === null) return null;
  const isGl2 = gl2ctx !== null;
  let renderer = createRenderer(gl, isGl2);
  if (renderer === null) return null;

  const lookahead = options.lookahead !== false;
  const chroma = options.chroma !== false;
  const adaptive = options.adaptive !== false;
  let order: TFieldOrder = options.fieldOrder ?? "tff";
  let level = levelFor(options.algorithm ?? "bwdif");

  let stopped = false;
  let raf: number | null = null;
  let vfc: number | null = null;

  // ── Horloge d'images ──
  const hasRvfc = typeof video.requestVideoFrameCallback === "function";
  let clock = chooseClock(hasRvfc, 0, 0, options.clock);
  let rvfcCalls = 0;
  /** Dernière image annoncée par le navigateur, et dernière image traitée. */
  let presented = 0;
  let presentedTime = 0;
  let taken = 0;
  /** Taille annoncée par la vidéo, et taille de l'image livrée déjà mesurée ? */
  let sourceWidth = 0;
  let sourceHeight = 0;
  let sized = false;
  let seeded = false;
  let startTime: number | null = null;
  /** `currentTime` au dernier envoi (horloge `pixels` : rien à comparer si la vidéo n'a pas avancé). */
  let lastTime = -1;
  /** `currentTime` de la dernière image neuve (horloge `pixels` : mesure de la cadence). */
  let freshClock = -1;
  let mediaTime = -1;
  let period = PERIOD_S;
  let measured = false;
  /** Avance de la vidéo (s) depuis le dernier rappel rVFC : au-delà de 0,5 s, il s'est tu. */
  let silent = 0;
  let silentCalls = 0;
  let silentTime = -1;
  /** rVFC s'est tu en cours de route : on reste sur les pixels, pour cette source. */
  let mute = false;
  /**
   * Nouvelle source alors que rVFC était écarté : on reste sur l'horloge de
   * repli, et on compte ses annonces ; suivies, il reprend la main.
   */
  let recheck = false;
  let recheckCalls = 0;
  let recheckPresented = 0;
  /** Mode demi-image, et parité de la trame fraîche des deux dernières images. */
  let halfFrame = false;
  let parityNew: 0 | 1 | null = null;
  let parityOld: 0 | 1 | null = null;
  let undecided = 0;
  /** Demi-image : images annoncées, et images manquées parmi elles (fenêtre de 100). */
  let seen = 0;
  let missed = 0;
  /** La boucle a été suspendue (page cachée, onglet masqué) : ce qui a passé entre-temps n'est pas un manque de rVFC. */
  let suspended = false;

  // ── Sorties ──
  /** Instant (horloge de `requestAnimationFrame`) d'arrivée de la dernière image, et sortie montrée. */
  let arrival = 0;
  let field: 0 | 1 = 1;
  /** `lookahead` : la plus récente a-t-elle été montrée à son tour (vidéo en pause) ? */
  let flushed = true;
  let lastTick = 0;
  let refresh = 1000 / 60;
  let windowStart = 0;
  let windowTicks = 0;
  let slow = 0;

  // ── État publié ──
  let frames = 0;
  let fields = 0;
  let skipped = 0;
  let lost = 0;
  let lit = false;
  let gaveUp = false;
  let firstTime: number | null = null;
  /**
   * Gel présumé : avance de la vidéo (s, cumulée par petits pas — un saut de
   * `currentTime`, retour au direct ou déplacement, n'est pas une avance) sans
   * image neuve ; puis vérification par les pixels (`signature`).
   */
  let stale = 0;
  let staleTime = -1;
  let probeAt = 0;
  let probeSignature: number | null = null;
  let frozenFor = 0;
  /** Aucune horloge ne voit les images, qui changent pourtant : chaque rafraîchissement en est une. */
  let blind = false;
  let error: string | null = null;
  let cpuMs = 0;
  /** Les premiers envois (et ceux qui suivent un changement de taille) relisent le code d'erreur. */
  let checks = 0;

  const onFrame: VideoFrameRequestCallback = (_now, meta) => {
    rvfcCalls++;
    presented = meta.presentedFrames;
    presentedTime = meta.mediaTime;
    if (!stopped) vfc = video.requestVideoFrameCallback(onFrame);
    wake();
  };

  /** Dessine la sortie voulue de l'image voulue, et relit quelques pixels tant que rien d'allumé n'est sorti. */
  const paint = (r: IDeinterlaceRenderer, age: 0 | 1, second: boolean) => {
    if (blind) r.draw("bob", 0, false, order, chroma);
    else if (halfFrame) {
      // Demi-image : la trame fraîche de l'image est gardée ; ses lignes
      // manquantes ont pour voisines la trame d'avant (dans la même image) et
      // celle d'après (la trame fraîche de l'image suivante) — exactement le
      // cas « 2e sortie » de bwdif (prev2 = cur, next2 = next).
      const keep =
        (age === 1 ? parityOld : parityNew) ?? keptParity(order, false);
      const algorithm = level.algorithm === "bwdif" ? "bwdif" : "bob";
      r.draw(algorithm, age, true, order, chroma, keep);
    } else r.draw(level.algorithm, age, second, order, chroma);
    fields++;
    if (!lit) lit = r.lit();
  };

  const tick = (now: number) => {
    raf = stopped ? null : requestAnimationFrame(tick);
    const r = renderer;
    if (stopped || r === null || gl.isContextLost()) return;

    // Cadence de l'écran, et repli si elle ne permet pas deux sorties par image.
    const dt = now - lastTick;
    lastTick = now;
    if (dt > 0 && dt < 250) {
      refresh += (dt - refresh) * 0.1;
      windowTicks++;
    } else {
      windowStart = now;
      windowTicks = 0;
      suspended = true;
    }
    if (
      adaptive &&
      !video.paused &&
      now - windowStart >= WINDOW_MS &&
      windowTicks > 0
    ) {
      const mean = (now - windowStart) / windowTicks;
      const rate = video.playbackRate > 0 ? video.playbackRate : 1;
      // Demi-image : une seule sortie par image reçue, rien à réduire.
      const lower = halfFrame
        ? level
        : degrade(level, mean, (period * 1000) / rate);
      // Deux fenêtres de suite : un à-coup isolé (chargement de la page) ne compte pas.
      slow = lower === level ? 0 : slow + 1;
      if (slow >= 2) {
        level = lower;
        slow = 0;
      }
      windowStart = now;
      windowTicks = 0;
    }

    const w = video.videoWidth;
    const h = video.videoHeight;
    // HAVE_CURRENT_DATA (2) : l'image de la position courante est disponible.
    if (w === 0 || h === 0 || video.readyState < 2) return;
    if (w !== sourceWidth || h !== sourceHeight) {
      // Nouvelle source (passage SD ↔ HD, contexte restauré) : on repart de zéro,
      // et la taille de l'image livrée sera mesurée au prochain envoi.
      sourceWidth = w;
      sourceHeight = h;
      sized = false;
      r.resize(canvas.width, canvas.height);
      checks = 0;
    }
    /**
     * Le canvas à la taille de l'image LIVRÉE à WebGL : une ligne du shader =
     * une ligne de la vidéo, un pixel = un texel ; la mise à l'échelle (et les
     * pixels non carrés) est laissée au CSS.
     *
     * Vérifiée sur les `CHECKS` premières images d'une source : la première
     * peut être encore celle d'avant le zap. Et une image VIDE n'est jamais
     * prise : Safari 27 (Mac, HLS natif) en livre alors que `readyState` vaut
     * 4, longtemps si la vidéo est en pause au chargement (constaté). La prendre
     * montrait du noir et figeait le canvas à la taille annoncée — 1920 pour
     * 1440 texels livrés, une bande noire à droite une fois la lecture partie.
     *
     * @returns `false` : image vide, redemandée au rafraîchissement suivant
     */
    const take = (): boolean => {
      error = r.upload(video, checks < CHECKS) ?? error;
      if (sized && checks >= CHECKS) return true;
      // Mesure impossible (tampon hors écran refusé) : la taille annoncée.
      const [tw, th] = r.measure() ?? [w, h];
      if (tw === 0 || th === 0) return false;
      checks++;
      const same = canvas.width === tw && canvas.height === th;
      if (!same) {
        canvas.width = tw;
        canvas.height = th;
      }
      if (!same || !sized) r.resize(tw, th);
      sized = true;
      return true;
    };

    const time = video.currentTime;
    startTime ??= time;
    // rVFC muet alors que la vidéo avance (constaté : Chrome/Brave sur un flux
    // PAFF, canvas figé) : les pixels prennent le relais, pour de bon.
    if (rvfcCalls !== silentCalls) silent = 0;
    else if (silentTime >= 0 && time > silentTime && time - silentTime < 0.25)
      silent += time - silentTime;
    silentCalls = rvfcCalls;
    silentTime = time;
    if (silent > 0.5 && rvfcCalls > 0) mute = true;
    clock = chooseClock(
      hasRvfc,
      rvfcCalls,
      time - startTime,
      options.clock,
      mute ? 1 : 0,
    );

    // Y a-t-il une NOUVELLE image ? `rvfc` : le navigateur l'a annoncée (ou
    // rien n'est encore affiché). `pixels` : la vidéo a avancé ET les pixels diffèrent.
    const t0 = performance.now();
    let fresh = false;
    /** L'image qui arrive n'a pas sa voisine en mémoire : elle repart seule. */
    let alone = false;
    /** Écarts avec l'image d'avant (lignes paires, impaires), et nombre d'images écoulées. */
    let gap: readonly [number, number, number] | null = null;
    let step = 1;
    try {
      if (blind) {
        if (time !== lastTime && take()) {
          fresh = true;
          alone = true;
          lastTime = time;
        }
      } else if (clock === "rvfc") {
        if ((presented !== taken || r.depth === 0) && take()) {
          // Rien d'annoncé (vidéo en pause, 1re image) : on amorce avec l'image
          // courante. Le navigateur l'annoncera peut-être ensuite : elle ne
          // doit pas passer pour la voisine d'elle-même (tissage à tort).
          const announced = presented !== taken;
          step = Math.max(presented - taken, 1);
          if (taken > 0 && step > 1) skipped += step - 1;
          taken = presented;
          if (halfFrame) {
            gap = r.compare();
            // Demi-image : chaque image manquée est une trame perdue. Constaté :
            // le rappel de Chrome ne suit pas 50 images/s (une sur deux à trois
            // lui échappe) ; les pixels, relus à chaque rafraîchissement, si.
            if (!suspended) {
              seen += step;
              missed += step - 1;
            }
            if (seen >= 100) {
              if (missed > seen / 4) mute = true;
              seen = 0;
              missed = 0;
            }
          }
          fresh = true;
          alone = seeded;
          seeded = !announced;
          if (announced) {
            suspended = false;
            if (isDiscontinuity(mediaTime, presentedTime, period)) alone = true;
            else if (step === 1 && mediaTime >= 0) {
              const delta = presentedTime - mediaTime;
              // Moyenne glissante de l'écart entre deux images qui se suivent (10 à 100 i/s).
              if (delta > 0.01 && delta < 0.1) {
                period = measured ? period + (delta - period) * 0.1 : delta;
                measured = true;
              }
            }
            mediaTime = presentedTime;
          }
        }
      } else if ((time !== lastTime || r.depth === 0) && take()) {
        gap = r.compare();
        if (gap[2] > 0) {
          fresh = true;
          alone = isDiscontinuity(lastTime, time, period);
          // Sans rVFC, la cadence se mesure entre deux images neuves.
          const delta = time - freshClock;
          if (freshClock >= 0 && delta > 0.01 && delta < 0.1) {
            period = measured ? period + (delta - period) * 0.1 : delta;
            measured = true;
          }
          freshClock = time;
        }
        lastTime = time;
      }

      if (recheck) {
        const images = presented - recheckPresented;
        // Même règle que pour l'écarter : au plus un quart d'images manquées sur 100.
        if (images >= 100 && rvfcCalls - recheckCalls >= 0.75 * images) {
          recheck = false;
          mute = false;
          blind = false;
          // L'image courante vient d'être prise par l'horloge de repli.
          taken = presented;
          mediaTime = presentedTime;
          seen = 0;
          missed = 0;
        } else if (images >= 100 || images < 0) {
          recheckCalls = rvfcCalls;
          recheckPresented = presented;
        }
      }

      const rate = video.playbackRate > 0 ? video.playbackRate : 1;
      const half = (period * 1000) / 2 / rate;
      if (fresh) {
        if (measured) halfFrame = !blind && isHalfFrame(1 / period, halfFrame);
        if (halfFrame) {
          const found = freshParity(
            alone || gap === null ? 0 : gap[0],
            alone || gap === null ? 0 : gap[1],
            parityNew,
            order,
            step,
          );
          if (!found.decided) undecided++;
          parityOld = parityNew;
          parityNew = found.parity;
        } else {
          parityOld = null;
          parityNew = null;
        }
        r.commit();
        if (alone) r.cut();
        frames++;
        arrival = now;
        // Demi-image, horloge aveugle : une seule sortie par image reçue.
        field = halfFrame || blind ? 1 : 0;
        flushed = false;
        // `lookahead` : on montre l'image d'AVANT, dont la suivante vient d'arriver.
        paint(r, lookahead && r.depth === 3 ? 1 : 0, false);
      } else if (r.depth === 0) {
        // Rien à montrer encore : l'image attendue est arrivée vide.
      } else if (
        field === 0 &&
        level.outputsPerFrame === 2 &&
        fieldDue(now - arrival, half, refresh) === 1
      ) {
        field = 1;
        paint(r, lookahead && r.depth === 3 ? 1 : 0, true);
      } else if (
        lookahead &&
        !flushed &&
        now - arrival > (video.paused ? 6 * half : 500)
      ) {
        // Plus d'image (pause, fin, tampon vide) : la plus récente, sans attendre sa suivante.
        flushed = true;
        paint(r, 0, level.outputsPerFrame === 2);
      }
    } catch (e) {
      // Image pas encore décodable (changement de source), origine refusée : la suivante.
      error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    if (fresh) cpuMs += (performance.now() - t0 - cpuMs) * 0.05;

    if (!lit && !gaveUp && time > 0) {
      firstTime ??= time;
      if (time - firstTime > BLACK_AFTER_S) {
        gaveUp = true;
        onFailure?.("black");
      }
    }
    // ── Gel ──
    // Soupçon : la vidéo a AVANCÉ d'une seconde sans image neuve. Constaté sur
    // iPhone (flux PAFF, HLS natif) : ce seul critère se déclenchait à tort, image
    // et son défilant normalement. On vérifie donc par les pixels, toutes les
    // demi-secondes : l'image courante est envoyée, dessinée, et son empreinte
    // comparée à la précédente.
    // - elle change : pas de gel, c'est l'HORLOGE qui ne voit rien — rVFC cède
    //   la place aux pixels, les pixels au rafraîchissement d'écran ;
    // - elle reste identique pendant STALL_AFTER_S de lecture : gel réel.
    // Seulement si le navigateur sait annoncer ses images (rVFC) : sinon une
    // image réellement fixe (mire) passerait pour un gel.
    if (fresh) {
      stale = 0;
      frozenFor = 0;
      probeSignature = null;
    } else if (staleTime >= 0 && time > staleTime && time - staleTime < 0.25)
      stale += time - staleTime;
    staleTime = time;
    if (
      !gaveUp &&
      hasRvfc &&
      !video.paused &&
      stale > 1 &&
      stale - probeAt >= 0.5
    ) {
      try {
        // Vide : pas d'empreinte, ce sondage ne compte pas.
        let signature: number | null = null;
        if (take()) {
          r.commit();
          r.cut();
          paint(r, 0, false);
          signature = r.signature();
        }
        if (signature === null) probeSignature = null;
        else if (probeSignature !== null && signature !== probeSignature) {
          if (clock === "rvfc" && options.clock === undefined) mute = true;
          else blind = true;
          stale = 0;
          frozenFor = 0;
          probeSignature = null;
        } else {
          if (probeSignature !== null) frozenFor += stale - probeAt;
          probeSignature = signature;
        }
      } catch (e) {
        error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      }
      probeAt = stale;
      if (frozenFor > STALL_AFTER_S) {
        gaveUp = true;
        onFailure?.("frozen");
      }
    }
    if (stale <= 1) probeAt = 0;

    // Vidéo en pause, tout est montré : la boucle s'arrête jusqu'au prochain
    // signal (`wake`). Seulement si rVFC annonce les images, et si aucune
    // n'est attendue (Safari en livre de vides, à redemander).
    const shown = lookahead
      ? flushed
      : field === 1 || level.outputsPerFrame === 1;
    if (
      video.paused &&
      shown &&
      clock === "rvfc" &&
      !blind &&
      rvfcCalls > 0 &&
      sized &&
      r.depth > 0 &&
      presented === taken &&
      raf !== null
    ) {
      cancelAnimationFrame(raf);
      raf = null;
    }
  };

  const start = () => {
    if (stopped) return;
    raf ??= requestAnimationFrame(tick);
    if (vfc === null && hasRvfc) vfc = video.requestVideoFrameCallback(onFrame);
  };
  const pause = () => {
    if (raf !== null) cancelAnimationFrame(raf);
    if (vfc !== null) video.cancelVideoFrameCallback(vfc);
    raf = null;
    vfc = null;
  };

  /** Relance la boucle arrêtée en pause ; sans effet si elle tourne. */
  const wake = () => {
    if (!document.hidden && renderer !== null) start();
  };

  // Page cachée : rien à dessiner. Au retour, l'image d'avant n'est plus la voisine.
  const onVisibility = () => {
    if (document.hidden) pause();
    else {
      renderer?.cut();
      start();
    }
  };
  // Contexte perdu (GPU repris par le système, onglet en arrière-plan sur
  // mobile) : `preventDefault` autorise la restauration ; toutes les
  // ressources sont alors à recréer.
  const onLost = (e: Event) => {
    e.preventDefault();
    lost++;
    pause();
    renderer = null;
  };
  const onRestored = () => {
    renderer = createRenderer(gl, isGl2);
    if (renderer === null) {
      error = "WebGL : contexte non restauré";
      return;
    }
    // Force `resize` (viewport, mesure de la taille) au prochain passage.
    sourceWidth = 0;
    checks = 0;
    if (!document.hidden) start();
  };
  /**
   * Nouvelle source sur la même vidéo (un zap) : la taille annoncée ne suffit
   * pas à la reconnaître. Chrome annonce 1920 × 1080 pour une HD carrée comme
   * pour une HD anamorphique (1440 × 1080, pixels 4:3) ; sans nouvelle mesure,
   * le canvas restait à 1920 et `texelFetch`, hors des 1440 texels livrés,
   * lisait du noir — une bande noire à droite (constaté, Chrome sur Mac).
   */
  const onEmptied = () => {
    sourceWidth = 0;
    sourceHeight = 0;
    recheck = (mute || blind) && options.clock === undefined;
    recheckCalls = rvfcCalls;
    recheckPresented = presented;
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  document.addEventListener("visibilitychange", onVisibility);
  video.addEventListener("emptied", onEmptied);
  for (const type of WAKE_EVENTS) video.addEventListener(type, wake);
  if (!document.hidden) start();

  return {
    stop() {
      stopped = true;
      pause();
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      document.removeEventListener("visibilitychange", onVisibility);
      video.removeEventListener("emptied", onEmptied);
      for (const type of WAKE_EVENTS) video.removeEventListener(type, wake);
      renderer?.dispose();
      renderer = null;
    },
    status: () => ({
      frames,
      lit,
      error,
      fields,
      skipped,
      algorithm: level.algorithm,
      outputsPerFrame: level.outputsPerFrame,
      fieldOrder: order,
      api: isGl2 ? "webgl2" : "webgl1",
      clock: blind ? "ticks" : clock,
      lookahead,
      chroma,
      width: canvas.width,
      height: canvas.height,
      fps: measured ? 1 / period : 0,
      cpuMs,
      lost,
      half: halfFrame,
      fresh: halfFrame ? parityNew : null,
      undecided,
    }),
    setFieldOrder(next) {
      order = next;
    },
  };
}
