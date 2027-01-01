/**
 * doc-figures — la bibliothèque de dessin des planches de la documentation média.
 *
 * Une planche est une chaîne SVG autonome (aucune police, aucune ressource externe, aucun script),
 * rendue en clair ou en sombre. Les éléments qui reviennent d'une planche à l'autre sont écrits ICI une
 * fois, en fonctions paramétrées : deux planches ne dessinent jamais deux têtes différentes.
 *
 * Emploi :
 *   import * as F from "./figures.mjs";
 *   const g = F.headGeometry({ cx: 200, cy: 150, u: 5 });          // 5 unités par centimètre
 *   const svg = F.figure({ width: 400, height: 300, theme: "dark", id: "p1", title: "…", desc: "…" },
 *     F.grid(12.5, 12.5, 387.5, 287.5, 25) + F.headTop(g, { labels: { left: "G", right: "D" } }) + F.number(1, 60, 60));
 *
 * LES FIGURES — une ligne chacune, avec ses paramètres (toutes rendent une chaîne SVG, sauf mention) :
 *   figure({ width, height, theme, id, title, desc }, body)   le document : style, motifs, titre et description
 *   sheet(theme, id)                                           la feuille de style seule (pour un SVG en ligne)
 *   TONES.light / TONES.dark                                   les tons : paper, ink, mute, con, grid, sound, left, cmd, alert…
 *  Primitives
 *   line(x1, y1, x2, y2, cls)   path(d, cls)   circle(x, y, r, cls)   rect(x, y, w, h, cls, rx)
 *   text(x, y, s, { anchor, cls, size })                       cls : tm gris, tb gras, ts son, tl gauche
 *   polyline(points, closed) → d    smooth(points, closed, tension) → d (Catmull-Rom)
 *   arrowHead(x, y, angle, cls, length, half)                  pointe fine, angle en radians de l'écran
 *   flow(points, cls, headCls, arrow)                          trait de signal fléché par des points
 *   arcArrow(cx, cy, r, from, to, cls, headCls, both)          arc fléché entre deux azimuts de la lib
 *  Dessin technique
 *   grid(x0, y0, x1, y1, step)                                 quadrillage à peine visible
 *   number(num, tx, ty, direction, length)                     numéro de repère, attache à 0 ou 45°
 *   tag(num, x, y)                                             numéro seul, sans attache (coin d'une vignette)
 *   dimension(x1, y1, x2, y2, offset, label, { gap })          cote horizontale ou verticale
 *   channels(x, y, count, above)                               cote d'un nombre de canaux sur un trait de bus
 *   axis({ x, y, length, vertical, min, max, minor, major, label, format, side }) → { svg, at }
 *   protractor({ cx, cy, r, step, long, label, format })       rapporteur : 0° en haut, positif à droite
 *  Tête et oreilles
 *   headGeometry({ cx, cy, u, halfWidth, halfLength, nose }) → géométrie (contour, left, right, at)
 *   headTop(geometry, { labels, shoulders, mics, cross, fill }) la tête vue de dessus, 15 × 19 cm par défaut
 *   headObstacle(geometry, gap) → polygone                     ce que la tête oppose au son
 *   soundPath(geometry, S, side, gap) → { points, direct, length }  trajet du son jusqu'à une oreille
 *   pinnaSide(x, y, h, { fill }) → { svg, duct }              le pavillon droit vu de côté
 *   dummyHeadSide(x, y, k, { fill, base }) → { svg, duct, at } tête de profil (tête artificielle si base)
 *   dummyHeadFront(x, y, k) → { svg, at }                      tête artificielle de face
 *  Son et matériel
 *   source(x, y)   ghost(x, y)                                 la source ; son double incertain, en pointillé
 *   wavefronts({ S, pitch, max, clip, obstacle, first })       fronts d'onde calculés, ombre comprise
 *   headphonesTop(geometry)                                    casque vu de dessus : arceau, coques, coussinets
 *   speakerTop(x, y, facing, size, cls)                        enceinte : caisse et membrane
 *   block(x, y, w, h, label, cls)                              bloc d'un schéma de signal
 *   command(x, y)   check(x, y)   warning(x, y)                losange de commande, coche, triangle d'alerte
 *  Signal (calcul, pas de SVG)
 *   spectrum(samples, size) → { re, im, size }   waveform(spec, t, { lowPassHz, rate }) → valeur
 *
 * Règles de trait (les classes CSS de sheet()) :
 *   .o  contour, 1,5        .d  détail, 0,9        .c  construction et cotes, 0,6, gris (.cd pointillé)
 *   .s  le son qui compte, 2 (rien n'est plus épais)        .l  le son vers la gauche, 1,5, tirets
 *   .v  commande, violet pointillé        .a  alerte, rouge, 1,5        .g  quadrillage, 0,5
 * Rôles : son et oreille droite en bleu plein ; oreille gauche en vert d'eau, hachurée, tirets ; commande
 * en violet pointillé avec losange ; alerte en rouge avec triangle. Jamais la couleur seule.
 * Texte : 14 unités au moins. Une planche de base 400 s'affiche à 343 px sur un téléphone de 375 px :
 * 14 unités y font 12 px. Dans une planche : des lettres, des nombres, des unités ; les phrases vont en légende.
 *
 * Repère : celui de l'écran (x vers la droite, y vers le bas). Azimut de la lib : 0° devant (vers le
 * haut de la planche), positif à DROITE.
 *
 * Module pur : ni Node ni DOM. Il se charge tel quel dans un script de build ou dans une page.
 * Les courbes de données, elles, ne sont pas d'ici : elles sont rendues par Apache ECharts.
 */

/** Les tons, refaits pour chaque thème (le sombre n'est pas le clair inversé). */
export const TONES = {
  light: {
    paper: "#ffffff",
    ink: "#1d2733",
    mute: "#55616e",
    con: "#8b96a3",
    grid: "#e8ecf1",
    skin1: "#f7f8fa",
    skin2: "#e3e7ec",
    shoulder: "#f3f5f8",
    body1: "#dfe4ea",
    body2: "#bcc5cf",
    sound: "#1f6fb2",
    left: "#1e7f73",
    cmd: "#5a3e99",
    alert: "#b3263a",
  },
  dark: {
    paper: "#0f1319",
    ink: "#dde3ea",
    mute: "#a3adb8",
    con: "#6f7985",
    grid: "#1b222b",
    skin1: "#252e39",
    skin2: "#171d25",
    shoulder: "#141a22",
    body1: "#444e5a",
    body2: "#2a323c",
    sound: "#6ab0e6",
    left: "#4fc0ab",
    cmd: "#b9a3f0",
    alert: "#ff7a70",
  },
};

/** Taille du texte d'une planche de base 400. */
export const TEXT = 14;
export const FONT =
  "ui-sans-serif, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Nombre écrit dans le SVG : deux décimales au plus. */
export const n = (v) => String(Math.round(v * 100) / 100);
const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const RAD = Math.PI / 180;

/** Direction d'un azimut de la lib (0° devant, positif à droite), dans le repère de l'écran. */
export const azimuthVector = (deg) => [
  Math.sin(deg * RAD),
  -Math.cos(deg * RAD),
];

/* ───────────────────────────── le document ───────────────────────────── */

/** La feuille de style d'une planche : toutes les couleurs et tous les traits sont ici. */
export function sheet(theme, id) {
  const T = TONES[theme];
  return (
    "text{font-family:" +
    FONT +
    ";font-size:" +
    TEXT +
    "px;fill:" +
    T.ink +
    ";paint-order:stroke;stroke:" +
    T.paper +
    ";stroke-width:3px;stroke-linejoin:round;font-variant-numeric:tabular-nums}" +
    ".tm{fill:" +
    T.mute +
    "}.tb{font-weight:650}.ts{fill:" +
    T.sound +
    "}.tl{fill:" +
    T.left +
    "}" +
    ".o,.d,.c,.s,.g,.l,.wf{fill:none;stroke-linecap:round;stroke-linejoin:round}" +
    ".o{stroke:" +
    T.ink +
    ";stroke-width:1.5}.d{stroke:" +
    T.ink +
    ";stroke-width:.9}" +
    ".c{stroke:" +
    T.con +
    ";stroke-width:.6}.cd{stroke-dasharray:3 2.5}" +
    ".g{stroke:" +
    T.grid +
    ";stroke-width:.5}" +
    ".s{stroke:" +
    T.sound +
    ";stroke-width:2}.s1{stroke:" +
    T.sound +
    ";stroke-width:1.2;fill:none}" +
    ".l{stroke:" +
    T.left +
    ";stroke-width:1.5;stroke-dasharray:6 3}.l1{stroke:" +
    T.left +
    ";stroke-width:1.2;fill:none}" +
    ".wf{stroke:" +
    T.sound +
    ";stroke-width:.9}.wsh{stroke-dasharray:1.2 2.6}" +
    ".fs{fill:" +
    T.sound +
    "}.fl{fill:" +
    T.left +
    "}.fi{fill:" +
    T.ink +
    "}.fp{fill:" +
    T.paper +
    "}.fc{fill:" +
    T.con +
    "}" +
    ".fm{fill:" +
    T.mute +
    "}.fh{fill:url(#" +
    id +
    "-hatch)}.fk{fill:url(#" +
    id +
    "-skin)}.fb{fill:url(#" +
    id +
    "-body)}" +
    ".fsh{fill:" +
    T.shoulder +
    "}.fa{fill:" +
    T.alert +
    "}.fv{fill:" +
    T.cmd +
    "}" +
    ".zoom *{vector-effect:non-scaling-stroke}.a{stroke:" +
    T.alert +
    ";stroke-width:1.5;fill:none}.v{stroke:" +
    T.cmd +
    ";stroke-width:1.2;stroke-dasharray:1.5 3;fill:none;stroke-linecap:round}"
  );
}

/**
 * Enveloppe une planche. title : l'alternative courte ; desc : la description longue.
 * id : préfixe des identifiants (unique quand plusieurs planches vivent dans la même page).
 */
export function figure(
  { width, height, theme = "light", id = "f", title = "", desc = "" },
  body,
) {
  const T = TONES[theme];
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    n(width) +
    " " +
    n(height) +
    '" width="' +
    n(width) +
    '" height="' +
    n(height) +
    '" role="img" aria-labelledby="' +
    id +
    "-t " +
    id +
    '-d">' +
    '<title id="' +
    id +
    '-t">' +
    esc(title) +
    '</title><desc id="' +
    id +
    '-d">' +
    esc(desc) +
    "</desc>" +
    "<style>" +
    sheet(theme, id) +
    "</style><defs>" +
    '<pattern id="' +
    id +
    '-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
    '<rect width="3" height="3" fill="' +
    T.paper +
    '"/><line x1="0" y1="0" x2="0" y2="3" stroke="' +
    T.left +
    '" stroke-width="1.1"/></pattern>' +
    '<radialGradient id="' +
    id +
    '-skin" cx="42%" cy="36%" r="75%"><stop offset="0" stop-color="' +
    T.skin1 +
    '"/><stop offset="1" stop-color="' +
    T.skin2 +
    '"/></radialGradient>' +
    '<linearGradient id="' +
    id +
    '-body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' +
    T.body1 +
    '"/><stop offset="1" stop-color="' +
    T.body2 +
    '"/></linearGradient>' +
    "</defs>" +
    '<rect width="' +
    n(width) +
    '" height="' +
    n(height) +
    '" fill="' +
    T.paper +
    '"/>' +
    body +
    "</svg>"
  );
}

/* ───────────────────────────── primitives ───────────────────────────── */

export const line = (x1, y1, x2, y2, cls, extra = "") =>
  '<line x1="' +
  n(x1) +
  '" y1="' +
  n(y1) +
  '" x2="' +
  n(x2) +
  '" y2="' +
  n(y2) +
  '" class="' +
  cls +
  '"' +
  extra +
  "/>";
export const path = (d, cls, extra = "") =>
  '<path d="' + d + '" class="' + cls + '"' + extra + "/>";
export const circle = (x, y, r, cls, extra = "") =>
  '<circle cx="' +
  n(x) +
  '" cy="' +
  n(y) +
  '" r="' +
  n(r) +
  '" class="' +
  cls +
  '"' +
  extra +
  "/>";
export const rect = (x, y, w, h, cls, rx = 0, extra = "") =>
  '<rect x="' +
  n(x) +
  '" y="' +
  n(y) +
  '" width="' +
  n(w) +
  '" height="' +
  n(h) +
  '"' +
  (rx ? ' rx="' + n(rx) + '"' : "") +
  ' class="' +
  cls +
  '"' +
  extra +
  "/>";
/** Texte ; anchor : start, middle ou end ; cls : tm (gris), tb (gras), ts, tl. */
export const text = (x, y, s, { anchor = "start", cls = "", size = 0 } = {}) =>
  '<text x="' +
  n(x) +
  '" y="' +
  n(y) +
  '"' +
  (anchor !== "start" ? ' text-anchor="' + anchor + '"' : "") +
  (cls ? ' class="' + cls + '"' : "") +
  (size ? ' style="font-size:' + size + 'px"' : "") +
  ">" +
  esc(s) +
  "</text>";
/** Ligne brisée passant par des points [x, y]. */
export const polyline = (points, closed = false) =>
  "M" +
  points.map((p) => n(p[0]) + "," + n(p[1])).join("L") +
  (closed ? "Z" : "");

/** Courbe lisse (Catmull-Rom) passant par les points ; closed : contour fermé. */
export function smooth(points, closed = false, tension = 0.5) {
  const N = points.length;
  const at = (i) =>
    closed ? points[(i + N) % N] : points[Math.max(0, Math.min(N - 1, i))];
  let d = "M" + n(points[0][0]) + "," + n(points[0][1]);
  for (let i = 0; i < (closed ? N : N - 1); i++) {
    const p0 = at(i - 1),
      p1 = at(i),
      p2 = at(i + 1),
      p3 = at(i + 2);
    const k = tension / 3;
    d +=
      "C" +
      n(p1[0] + (p2[0] - p0[0]) * k) +
      "," +
      n(p1[1] + (p2[1] - p0[1]) * k) +
      " " +
      n(p2[0] - (p3[0] - p1[0]) * k) +
      "," +
      n(p2[1] - (p3[1] - p1[1]) * k) +
      " " +
      n(p2[0]) +
      "," +
      n(p2[1]);
  }
  return d + (closed ? "Z" : "");
}

/** Pointe de flèche fine, sommet en (x, y), dirigée selon l'angle (radians, repère de l'écran). */
export function arrowHead(x, y, angle, cls = "fc", length = 7, half = 2.1) {
  const bx = x - length * Math.cos(angle),
    by = y - length * Math.sin(angle);
  const px = -Math.sin(angle) * half,
    py = Math.cos(angle) * half;
  return (
    '<polygon points="' +
    n(x) +
    "," +
    n(y) +
    " " +
    n(bx + px) +
    "," +
    n(by + py) +
    " " +
    n(bx - px) +
    "," +
    n(by - py) +
    '" class="' +
    cls +
    '"/>'
  );
}

/** Trait de signal passant par des points, fléché au bout ; cls : c, d, s, l, v ou a. */
export function flow(points, cls = "d", headCls = "fi", arrow = true) {
  const a = points[points.length - 2],
    b = points[points.length - 1];
  return (
    path(polyline(points), cls) +
    (arrow
      ? arrowHead(
          b[0],
          b[1],
          Math.atan2(b[1] - a[1], b[0] - a[0]),
          headCls,
          7,
          2.3,
        )
      : "")
  );
}
/** Arc fléché de centre (cx, cy), entre deux azimuts de la lib (0° en haut, positif à droite) ; both : une pointe à chaque bout. */
export function arcArrow(
  cx,
  cy,
  r,
  from,
  to,
  cls = "c",
  headCls = "fc",
  both = false,
) {
  const P = (az) => [cx + r * Math.sin(az * RAD), cy - r * Math.cos(az * RAD)];
  const a = P(from),
    b = P(to),
    clockwise = to > from;
  const head = (p, az, cw) =>
    arrowHead(p[0], p[1], az * RAD + (cw ? 0 : Math.PI), headCls, 7, 2.3);
  return (
    path(
      "M" +
        n(a[0]) +
        "," +
        n(a[1]) +
        "A" +
        n(r) +
        "," +
        n(r) +
        " 0 " +
        (Math.abs(to - from) > 180 ? 1 : 0) +
        " " +
        (clockwise ? 1 : 0) +
        " " +
        n(b[0]) +
        "," +
        n(b[1]),
      cls,
    ) +
    head(b, to, clockwise) +
    (both ? head(a, from, !clockwise) : "")
  );
}
/** Bloc d'un schéma de signal, avec son étiquette (un nombre ou un signe). */
export const block = (x, y, w, h, label = "", cls = "fp") =>
  rect(x, y, w, h, "o " + cls, 3, ' style="stroke-width:1.2"') +
  (label ? text(x + w / 2, y + h / 2 + 4.9, label, { anchor: "middle" }) : "");
/** Cote d'un nombre de canaux, posée SUR le trait d'un bus : une barre oblique et le nombre. */
export const channels = (x, y, count, above = true) =>
  line(x - 3, y + 5, x + 3, y - 5, "d") +
  text(x, above ? y - 9 : y + 20, count, { anchor: "middle", cls: "tm" });
/** Numéro seul, sans attache : le coin d'une vignette. */
export const tag = (num, x, y) =>
  '<g class="num">' +
  circle(x, y, 10.5, "c fp", ' style="stroke-width:1"') +
  text(x, y + 4.9, num, { anchor: "middle" }) +
  "</g>";
/** Le losange de la commande. */
export const command = (x, y, r = 6) =>
  path(
    "M" +
      n(x) +
      "," +
      n(y - r) +
      "L" +
      n(x + r) +
      "," +
      n(y) +
      "L" +
      n(x) +
      "," +
      n(y + r) +
      "L" +
      n(x - r) +
      "," +
      n(y) +
      "Z",
    "fv",
  );
/** La coche : c'est le bon emploi. */
export const check = (x, y) =>
  circle(x, y, 8, "d", ' style="stroke-width:.8"') +
  path(
    "M" + n(x - 4) + "," + n(y + 0.3) + "l2.8,3.2 l5.2,-6.6",
    "d",
    ' style="stroke-width:1.3"',
  );
/** Le triangle d'alerte. */
export const warning = (x, y) =>
  path(
    "M" +
      n(x) +
      "," +
      n(y - 8.5) +
      "L" +
      n(x + 9) +
      "," +
      n(y + 7) +
      "H" +
      n(x - 9) +
      "Z",
    "a",
    ' style="stroke-width:1.2;stroke-linejoin:round"',
  ) +
  path(
    "M" + n(x) + "," + n(y - 3) + "v5.5",
    "a",
    ' style="stroke-width:1.4;stroke-linecap:round"',
  ) +
  circle(x, y + 4.6, 0.9, "fa");

/** Quadrillage à peine visible, de pas constant, aligné sur (x0, y0). */
export function grid(x0, y0, x1, y1, step) {
  let d = "";
  for (let x = x0; x <= x1 + 0.01; x += step)
    d += "M" + n(x) + "," + n(y0) + "V" + n(y1);
  for (let y = y0; y <= y1 + 0.01; y += step)
    d += "M" + n(x0) + "," + n(y) + "H" + n(x1);
  return path(d, "g");
}

/**
 * Numéro de repère : petit cercle fin sur fond de page, posé HORS du sujet, relié à sa cible par une
 * ligne d'attache fine. direction : en degrés de l'écran, multiple de 45 (0 = vers la droite, −90 =
 * vers le haut) ; length : longueur de l'attache.
 */
export function number(num, tx, ty, direction = -45, length = 26) {
  const a = direction * RAD,
    r = 10.5;
  const ex = tx + length * Math.cos(a),
    ey = ty + length * Math.sin(a);
  const cx = ex + r * Math.cos(a),
    cy = ey + r * Math.sin(a);
  return (
    '<g class="num">' +
    line(tx, ty, ex, ey, "c") +
    circle(tx, ty, 1.5, "fc") +
    circle(cx, cy, r, "c fp", ' style="stroke-width:1"') +
    text(cx, cy + 4.9, num, { anchor: "middle" }) +
    "</g>"
  );
}

/**
 * Cote de dessin technique entre deux points alignés (horizontale ou verticale) : lignes d'attache,
 * ligne de cote à la distance offset (signée), deux flèches fines, valeur au milieu.
 */
export function dimension(
  x1,
  y1,
  x2,
  y2,
  offset,
  label,
  { cls = "c", textCls = "tm", gap = 3 } = {},
) {
  const horizontal = Math.abs(y2 - y1) < Math.abs(x2 - x1);
  const sign = Math.sign(offset) || 1;
  let s = "";
  if (horizontal) {
    const y = (offset > 0 ? Math.max(y1, y2) : Math.min(y1, y2)) + offset;
    s +=
      line(x1, y1 + gap * sign, x1, y + 3 * sign, cls) +
      line(x2, y2 + gap * sign, x2, y + 3 * sign, cls);
    const a = Math.min(x1, x2),
      b = Math.max(x1, x2);
    s +=
      line(a, y, b, y, cls) +
      arrowHead(a, y, Math.PI, "fc") +
      arrowHead(b, y, 0, "fc");
    s += text((a + b) / 2, sign > 0 ? y + 16 : y - 5, label, {
      anchor: "middle",
      cls: textCls,
    });
  } else {
    const x = (offset > 0 ? Math.max(x1, x2) : Math.min(x1, x2)) + offset;
    s +=
      line(x1 + gap * sign, y1, x + 3 * sign, y1, cls) +
      line(x2 + gap * sign, y2, x + 3 * sign, y2, cls);
    const a = Math.min(y1, y2),
      b = Math.max(y1, y2);
    s +=
      line(x, a, x, b, cls) +
      arrowHead(x, a, -Math.PI / 2, "fc") +
      arrowHead(x, b, Math.PI / 2, "fc");
    s += text(x + 6 * sign, (a + b) / 2 + 5, label, {
      anchor: sign > 0 ? "start" : "end",
      cls: textCls,
    });
  }
  return s;
}

/**
 * Axe gradué, horizontal ou vertical. Rend { svg, at } : at(valeur) donne la position sur l'axe.
 * minor, major, label : pas des petites graduations, des grandes, des valeurs écrites.
 * side : +1 graduations et valeurs sous l'axe (ou à gauche d'un axe vertical), −1 de l'autre côté.
 */
export function axis({
  x,
  y,
  length,
  vertical = false,
  min,
  max,
  minor,
  major,
  label,
  format = String,
  side = 1,
  baseline = true,
}) {
  const at = (v) =>
    vertical
      ? y - ((v - min) / (max - min)) * length
      : x + ((v - min) / (max - min)) * length;
  let d = "",
    s = "";
  const count = Math.round((max - min) / minor);
  for (let i = 0; i <= count; i++) {
    const v = min + i * minor,
      p = at(v);
    const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6;
    const isLabel = label && Math.abs(v / label - Math.round(v / label)) < 1e-6;
    const len = (isMajor ? 6 : 3) * side;
    d += vertical
      ? "M" + n(x) + "," + n(p) + "h" + n(-len)
      : "M" + n(p) + "," + n(y) + "v" + n(len);
    if (isLabel)
      s += vertical
        ? text(x - 9 * side, p + 4.9, format(v), {
            anchor: side > 0 ? "end" : "start",
            cls: "tm",
          })
        : text(p, y + (side > 0 ? 20 : -10), format(v), {
            anchor: "middle",
            cls: "tm",
          });
  }
  if (baseline)
    d += vertical
      ? "M" + n(x) + "," + n(y) + "V" + n(y - length)
      : "M" + n(x) + "," + n(y) + "H" + n(x + length);
  return { svg: path(d, "c") + s, at };
}

/**
 * Rapporteur : cercle gradué tous les step degrés, trait long tous les long degrés, valeur écrite
 * tous les label degrés. Azimut de la lib : 0° en haut, positif à droite, de −180° à +180°.
 */
export function protractor({
  cx,
  cy,
  r,
  step = 5,
  long = 30,
  label = 30,
  format = (a) => (a + "°").replace("-", "−"),
}) {
  let d = "",
    s = "";
  for (let a = -180 + step; a <= 180; a += step) {
    const [ux, uy] = azimuthVector(a);
    const len = a % long === 0 ? 8 : a % 15 === 0 ? 5.5 : 3.5;
    d +=
      "M" +
      n(cx + r * ux) +
      "," +
      n(cy + r * uy) +
      "L" +
      n(cx + (r + len) * ux) +
      "," +
      n(cy + (r + len) * uy);
    if (label && a % label === 0) {
      const anchor = Math.abs(ux) < 0.2 ? "middle" : ux > 0 ? "start" : "end";
      const tx = cx + (r + 12) * ux,
        ty =
          cy +
          (r + 12) * uy +
          (uy < -0.2 ? 0 : uy > 0.2 ? 10.5 : 4.9) +
          (Math.abs(ux) > 0.2 ? uy * 4 : 0);
      s += text(tx, ty, format(a), { anchor, cls: "tm" });
    }
  }
  return circle(cx, cy, r, "c") + path(d, "c") + s;
}

/* ───────────────────────────── géométrie ───────────────────────────── */

/** Enveloppe convexe (chaîne monotone). */
export function hull(points) {
  const p = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [],
    upper = [];
  for (const q of p) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0
    )
      lower.pop();
    lower.push(q);
  }
  for (const q of p.reverse()) {
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0
    )
      upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
/** Le point est-il dans le polygone ? */
export function inside(p, polygon) {
  let c = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i],
      b = polygon[j];
    if (
      a[1] > p[1] !== b[1] > p[1] &&
      p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      c = !c;
  }
  return c;
}
/** Distances d'entrée et de sortie d'un rayon (origine S, direction unitaire) dans un polygone convexe, ou null. */
function rayThrough(S, ux, uy, polygon) {
  let near = Infinity,
    far = -Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j],
      b = polygon[i];
    const ex = b[0] - a[0],
      ey = b[1] - a[1],
      den = ux * ey - uy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((a[0] - S[0]) * ey - (a[1] - S[1]) * ex) / den;
    const w = ((a[0] - S[0]) * uy - (a[1] - S[1]) * ux) / den;
    if (t > 0 && w >= 0 && w <= 1) {
      near = Math.min(near, t);
      far = Math.max(far, t);
    }
  }
  return near === Infinity ? null : [near, far];
}
const lengthOf = (points) =>
  points.reduce(
    (s, p, i) =>
      i ? s + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0,
    0,
  );

/**
 * La tête vue de dessus, en vraies proportions : 15 cm de large, 19 cm de long (hors nez), plus large
 * vers l'arrière, nez fin, pavillons un peu en arrière de l'axe des oreilles et décollés vers l'arrière.
 * u : unités par centimètre. Rend la géométrie dont se servent les autres fonctions.
 */
export function headGeometry({
  cx,
  cy,
  u,
  halfWidth = 7.5,
  halfLength = 9.5,
  nose = 1.8,
}) {
  const a = halfWidth * u,
    b = halfLength * u;
  const at = (deg) => {
    const c = Math.cos(deg * RAD),
      s = Math.sin(deg * RAD);
    // Un crâne n'est pas une ellipse : front et nuque plus pleins (exposant 0,86), plus large vers l'arrière.
    const x = a * Math.sign(s) * Math.abs(s) ** 0.86 * (1 - 0.07 * c);
    let y = -b * Math.sign(c) * Math.abs(c) ** 0.86;
    // Le nez : fin, raccordé au front par un congé (cosinus élevé à la puissance 2,6 : pas d'arête à la base).
    if (c > 0 && Math.abs(x) < 1.7 * u)
      y -= nose * u * Math.cos((Math.PI * x) / (3.4 * u)) ** 2.6;
    return [cx + x, cy + y];
  };
  const contour = [];
  for (let deg = -180; deg < 180; deg += Math.abs(deg) < 16 ? 0.2 : 1)
    contour.push(at(deg));
  // Le pavillon vu de dessus : une lame d'épaisseur variable, attachée devant, décollée du crâne vers
  // l'arrière (la conque reste ouverte entre la lame et le crâne), avec son ourlet (l'hélix) au bord.
  const ear = (side) => {
    const front = at(side * 87),
      rear = at(side * 109);
    const tip = [rear[0] + side * 1.75 * u, rear[1] + 0.15 * u];
    const q = [front[0] + side * 2.15 * u, front[1] + 0.7 * u];
    const outer = [],
      inner = [],
      rim = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const p = [
        (1 - t) ** 2 * front[0] + 2 * t * (1 - t) * q[0] + t * t * tip[0],
        (1 - t) ** 2 * front[1] + 2 * t * (1 - t) * q[1] + t * t * tip[1],
      ];
      const dx = 2 * (1 - t) * (q[0] - front[0]) + 2 * t * (tip[0] - q[0]),
        dy = 2 * (1 - t) * (q[1] - front[1]) + 2 * t * (tip[1] - q[1]);
      const d = Math.hypot(dx, dy) || 1;
      // La normale qui regarde le crâne.
      let nx = -dy / d,
        ny = dx / d;
      if (nx * (cx - p[0]) + ny * (cy - p[1]) < 0) {
        nx = -nx;
        ny = -ny;
      }
      const thick =
        u * (0.3 + 0.75 * Math.sin(Math.PI * Math.min(1, t * 1.1)) ** 0.7);
      outer.push(p);
      inner.unshift([p[0] + nx * thick, p[1] + ny * thick]);
      if (t > 0.12) rim.push([p[0] + nx * 0.28 * u, p[1] + ny * 0.28 * u]);
    }
    // L'entrée du conduit : dans la conque, que la lame ouvre vers le côté ; visée sur la face externe, à mi-longueur.
    return { side, front, rear, tip, outer, inner, rim, duct: outer[8] };
  };
  return { cx, cy, u, a, b, at, contour, left: ear(-1), right: ear(1) };
}

/**
 * La tête vue de dessus. labels : { left, right } (les lettres G et D) ou null ; shoulders : épaules
 * esquissées en gris clair ; mics : un micro à l'entrée de chaque conduit (tête artificielle).
 */
export function headTop(
  geometry,
  {
    labels = null,
    shoulders = true,
    mics = false,
    cross = true,
    fill = "fk",
  } = {},
) {
  const { cx, cy, u, contour, left, right } = geometry;
  let s = "";
  if (shoulders)
    s +=
      '<ellipse cx="' +
      n(cx) +
      '" cy="' +
      n(cy + 1.2 * u) +
      '" rx="' +
      n(19.5 * u) +
      '" ry="' +
      n(6.2 * u) +
      '" class="c fsh"/>';
  for (const e of [left, right])
    s +=
      path(
        polyline(e.outer.concat(e.inner), true),
        "d " + (e.side > 0 ? "fs" : "fh"),
      ) + path(polyline(e.rim), "d", ' style="stroke-width:.45;opacity:.7"');
  s += path(polyline(contour, true), "o " + fill);
  if (cross)
    s += path(
      "M" +
        n(cx - 3.5) +
        "," +
        n(cy) +
        "h7M" +
        n(cx) +
        "," +
        n(cy - 3.5) +
        "v7",
      "c",
    );
  if (mics)
    for (const e of [left, right])
      s += circle(e.duct[0], e.duct[1], 0.32 * u, "fi");
  if (labels) {
    s += text(left.tip[0] - 8, left.tip[1] + 9, labels.left, {
      anchor: "end",
      cls: "tb tl",
    });
    s += text(right.tip[0] + 8, right.tip[1] + 9, labels.right, {
      cls: "tb ts",
    });
  }
  return s;
}

/** L'obstacle que la tête oppose au son : l'enveloppe convexe du crâne et des pavillons, écartée de gap. */
export function headObstacle(geometry, gap = 0) {
  const { cx, cy, contour, left, right } = geometry;
  const push = (p) => {
    const d = Math.hypot(p[0] - cx, p[1] - cy) || 1;
    return [p[0] + (gap * (p[0] - cx)) / d, p[1] + (gap * (p[1] - cy)) / d];
  };
  return hull(
    contour.concat(left.outer, left.inner, right.outer, right.inner).map(push),
  );
}

/**
 * Le trajet du son de la source S à une oreille (side : −1 gauche, +1 droite) : la ligne droite quand
 * l'oreille est en vue, sinon le plus court chemin qui contourne la tête — une tangente, puis l'arc qui
 * épouse le crâne. Calculé, pas dessiné. Rend { points, direct, length } (longueur en unités).
 */
export function soundPath(geometry, S, side, gap = 2.5) {
  const e = side < 0 ? geometry.left : geometry.right;
  const { cx, cy } = geometry;
  const d = Math.hypot(e.duct[0] - cx, e.duct[1] - cy);
  const target = [
    e.duct[0] + (gap * (e.duct[0] - cx)) / d,
    e.duct[1] + (gap * (e.duct[1] - cy)) / d,
  ];
  const obstacle = headObstacle(geometry, gap * 0.6);
  let direct = true;
  for (let t = 0.02; t < 0.985; t += 0.01)
    if (
      inside(
        [S[0] + (target[0] - S[0]) * t, S[1] + (target[1] - S[1]) * t],
        obstacle,
      )
    ) {
      direct = false;
      break;
    }
  if (direct)
    return {
      points: [S, target],
      direct,
      length: Math.hypot(target[0] - S[0], target[1] - S[1]),
    };
  const around = hull(headObstacle(geometry, gap).concat([S]));
  const iS = around.findIndex((p) => p === S);
  let iT = 0,
    best = Infinity;
  around.forEach((p, i) => {
    const q = Math.hypot(p[0] - target[0], p[1] - target[1]);
    if (q < best) {
      best = q;
      iT = i;
    }
  });
  const walk = (step) => {
    const out = [];
    for (let i = iS; ; i = (i + step + around.length) % around.length) {
      out.push(around[i]);
      if (i === iT) break;
    }
    return out;
  };
  const one = walk(1),
    two = walk(-1);
  const points = lengthOf(one) <= lengthOf(two) ? one : two;
  return { points, direct, length: lengthOf(points) };
}

/**
 * Fronts d'onde : cercles centrés sur la source S, au pas constant pitch, jusqu'au rayon max, rognés au
 * cadre clip = [x0, y0, x1, y1]. Leur trait pâlit comme l'amplitude (1/r). Derrière l'obstacle (polygone
 * convexe), le front est dans l'ombre : pointillé et plus pâle. Dans l'obstacle, il n'est pas tracé.
 */
export function wavefronts({
  S,
  pitch,
  max,
  clip,
  obstacle = null,
  first = 1,
}) {
  let s = "";
  const step = 0.5;
  for (let k = first; k * pitch <= max; k++) {
    const R = k * pitch,
      opacity = Math.max(0.2, Math.min(1, (2.4 * pitch) / R));
    const states = [];
    for (let deg = 0; deg < 360; deg += step) {
      const ux = Math.cos(deg * RAD),
        uy = Math.sin(deg * RAD),
        x = S[0] + R * ux,
        y = S[1] + R * uy;
      let state = 1;
      if (x < clip[0] || x > clip[2] || y < clip[1] || y > clip[3]) state = 0;
      else if (obstacle) {
        const hit = rayThrough(S, ux, uy, obstacle);
        if (hit && R > hit[0]) state = R < hit[1] ? 0 : 2;
      }
      states.push(state);
    }
    const N = states.length;
    if (states.every((v) => v === 1)) {
      s += circle(S[0], S[1], R, "wf", ' opacity="' + n(opacity) + '"');
      continue;
    }
    const start = states.findIndex((v, i) => v !== states[(i - 1 + N) % N]);
    if (start < 0) continue;
    for (let i = 0; i < N;) {
      const from = (start + i) % N,
        state = states[from];
      let len = 1;
      while (i + len < N && states[(start + i + len) % N] === state) len++;
      if (state) {
        const a0 = from * step * RAD,
          a1 = (from + len - 1) * step * RAD;
        s += path(
          "M" +
            n(S[0] + R * Math.cos(a0)) +
            "," +
            n(S[1] + R * Math.sin(a0)) +
            "A" +
            n(R) +
            "," +
            n(R) +
            " 0 " +
            ((len - 1) * step > 180 ? 1 : 0) +
            " 1 " +
            n(S[0] + R * Math.cos(a1)) +
            "," +
            n(S[1] + R * Math.sin(a1)),
          state === 2 ? "wf wsh" : "wf",
          ' opacity="' + n(state === 2 ? opacity * 0.75 : opacity) + '"',
        );
      }
      i += len;
    }
  }
  return s;
}

/** La source ponctuelle : un point plein et son anneau. */
/** Le double incertain d'une source : un anneau pointillé, vide. */
export const ghost = (x, y) =>
  circle(x, y, 7, "c cd", ' style="stroke-width:.9"');
export const source = (x, y) =>
  circle(x, y, 7, "s1 fp", ' style="stroke-width:.9"') +
  circle(x, y, 3.2, "fs");

/* ───────────────────────────── matériel ───────────────────────────── */

/** Le casque vu de dessus, posé sur la tête : arceau, coques, coussinets. */
export function headphonesTop(geometry) {
  const { cx, cy, u, a } = geometry;
  const y = cy + 0.9 * u;
  let s = rect(
    cx - a - 1.6 * u,
    y - 0.55 * u,
    2 * a + 3.2 * u,
    1.1 * u,
    "d fp",
    0.5 * u,
  );
  for (const side of [-1, 1]) {
    const x = cx + side * (a + 0.2 * u);
    s += rect(
      side > 0 ? x : x - 1.1 * u,
      y - 3.3 * u,
      1.1 * u,
      6.6 * u,
      "d fsh",
      0.5 * u,
    );
    s += rect(
      side > 0 ? x + 1.1 * u : x - 3.4 * u,
      y - 3.9 * u,
      2.3 * u,
      7.8 * u,
      "o " + (side > 0 ? "fs" : "fh"),
      0.9 * u,
    );
  }
  return s;
}

/** L'enceinte vue de dessus ou de côté : caisse et membrane, tournée vers l'angle facing (degrés de l'écran). size : largeur de la caisse. */
export function speakerTop(x, y, facing, size = 16, cls = "fp") {
  const w = size,
    h = size * 0.8;
  return (
    '<g transform="translate(' +
    n(x) +
    " " +
    n(y) +
    ") rotate(" +
    n(facing) +
    ')">' +
    path(
      "M" +
        n(-h * 0.55) +
        "," +
        n(-w * 0.36) +
        "L" +
        n(h * 0.25) +
        "," +
        n(-w / 2) +
        "L" +
        n(h * 0.25) +
        "," +
        n(w / 2) +
        "L" +
        n(-h * 0.55) +
        "," +
        n(w * 0.36) +
        "Z",
      "o " + cls,
      ' style="stroke-width:1.1"',
    ) +
    path(
      "M" +
        n(h * 0.25) +
        "," +
        n(-w * 0.34) +
        "L" +
        n(h * 0.02) +
        "," +
        n(-w * 0.1) +
        "V" +
        n(w * 0.1) +
        "L" +
        n(h * 0.25) +
        "," +
        n(w * 0.34),
      "d",
    ) +
    "</g>"
  );
}

/**
 * Le pavillon de l'oreille DROITE vu de côté (le visage est à droite) : hélix, anthélix et ses deux
 * racines, tragus, conque, lobe, entrée du conduit. Tient dans une boîte de hauteur h, coin haut-gauche (x, y).
 * Rend { svg, duct } : duct est le centre de l'entrée du conduit.
 */
export function pinnaSide(x, y, h, { fill = "fk" } = {}) {
  const P = (px, py) => n(x + px * h) + "," + n(y + py * h);
  const C = (...v) =>
    "C" + P(v[0], v[1]) + " " + P(v[2], v[3]) + " " + P(v[4], v[5]);
  const outline =
    "M" +
    P(0.5, 0.2) +
    C(0.5, 0.05, 0.3, -0.02, 0.16, 0.06) +
    C(0.02, 0.14, -0.02, 0.34, 0.03, 0.52) +
    C(0.07, 0.68, 0.16, 0.78, 0.22, 0.86) +
    C(0.26, 0.96, 0.38, 1.02, 0.44, 0.94) +
    C(0.48, 0.88, 0.47, 0.78, 0.46, 0.72) +
    "L" +
    P(0.47, 0.63) +
    C(0.56, 0.61, 0.58, 0.5, 0.5, 0.46) +
    C(0.47, 0.4, 0.5, 0.3, 0.5, 0.2) +
    "Z";
  const helix =
    "M" +
    P(0.46, 0.25) +
    C(0.44, 0.12, 0.3, 0.07, 0.19, 0.13) +
    C(0.09, 0.2, 0.07, 0.36, 0.1, 0.5) +
    C(0.13, 0.62, 0.18, 0.7, 0.23, 0.76);
  const anti =
    "M" +
    P(0.3, 0.79) +
    C(0.2, 0.66, 0.17, 0.5, 0.22, 0.38) +
    C(0.25, 0.3, 0.3, 0.22, 0.38, 0.2) +
    "M" +
    P(0.22, 0.38) +
    C(0.28, 0.36, 0.36, 0.36, 0.43, 0.33);
  const concha =
    "M" +
    P(0.45, 0.44) +
    C(0.37, 0.4, 0.27, 0.44, 0.27, 0.54) +
    C(0.27, 0.64, 0.34, 0.7, 0.42, 0.68) +
    C(0.45, 0.67, 0.46, 0.65, 0.47, 0.63);
  const cx = x + 0.41 * h,
    cy = y + 0.535 * h;
  return {
    svg:
      path(outline, "o " + fill, ' style="stroke-width:1.2"') +
      path(helix + anti + concha, "d", ' style="stroke-width:.75"') +
      '<ellipse cx="' +
      n(cx) +
      '" cy="' +
      n(cy) +
      '" rx="' +
      n(0.035 * h) +
      '" ry="' +
      n(0.055 * h) +
      '" class="fi"/>',
    duct: [cx, cy],
  };
}

/* ───────────────────────────── tête artificielle ───────────────────────────── */

/**
 * Une tête artificielle de mesure, sobre : crâne, nez, menton, cou court, socle. Les points sont en
 * millimètres dans une boîte de 220 (profondeur) ou 180 (largeur) par 280 (hauteur), les dimensions
 * hors tout publiées par le constructeur de la KU 100 ; k : unités par millimètre ; (x, y) : coin haut-gauche.
 * Dessin original, fait pour cette documentation : ni décalque ni logo.
 */
const DUMMY_SIDE = [
  [108, 0],
  [150, 10],
  [182, 38],
  [194, 70],
  [197, 92],
  [195, 103],
  [207, 122],
  [220, 140],
  [212, 150],
  [201, 152],
  [204, 162],
  [202, 170],
  [204, 178],
  [199, 186],
  [200, 198],
  [190, 210],
  [168, 214],
  [152, 216],
  [146, 232],
  [146, 262],
  [66, 262],
  [64, 232],
  [58, 206],
  [30, 188],
  [10, 160],
  [1, 120],
  [2, 85],
  [16, 45],
  [48, 14],
  [80, 2],
];
// De face : tempes pleines, pommettes, angle de la mâchoire marqué, menton étroit.
const DUMMY_FRONT = [
  [90, 0],
  [116, 3],
  [139, 17],
  [154, 42],
  [160, 74],
  [160, 102],
  [158, 126],
  [154, 150],
  [148, 170],
  [140, 185],
  [126, 200],
  [108, 211],
  [90, 214],
];

/** De profil, tournée vers la droite : on voit le pavillon droit. Rend { svg, duct, at } (at : mm vers unités). */
export function dummyHeadSide(x, y, k, { fill = "fb", base = true } = {}) {
  const at = (mx, my) => [x + mx * k, y + my * k];
  const pinna = pinnaSide(x + 66 * k, y + 100 * k, 64 * k, { fill });
  const socket = (my) => rect(x + 100 * k, y + my * k, 16 * k, 3 * k, "fi");
  // base : le socle et les filetages d'une tête artificielle ; sans elle, une tête d'auditeur coupée au cou.
  const stand = base
    ? rect(x + 40 * k, y + 250 * k, 132 * k, 30 * k, "o fb", 5 * k) +
      line(x + 44 * k, y + 258 * k, x + 168 * k, y + 258 * k, "c") +
      socket(-2.2) +
      socket(279.2)
    : "";
  return {
    svg:
      path(
        smooth(
          DUMMY_SIDE.map((p) => at(p[0], p[1])),
          true,
          0.5,
        ),
        "o " + fill,
      ) +
      stand +
      pinna.svg,
    duct: pinna.duct,
    at,
  };
}
/** De face : son oreille DROITE est à gauche de l'image. Rend { svg, at, ears } (ears : le bord externe de chaque pavillon). */
export function dummyHeadFront(x, y, k) {
  const at = (mx, my) => [x + mx * k, y + my * k];
  const outline = DUMMY_FRONT.concat(
    DUMMY_FRONT.slice(1, -1)
      .reverse()
      .map((p) => [180 - p[0], p[1]]),
  );
  const ear = (m) => {
    const P = (px, py) => {
      const q = at(m ? 180 - px : px, py);
      return n(q[0]) + "," + n(q[1]);
    };
    return (
      path(
        "M" +
          P(162, 102) +
          "C" +
          P(175, 96) +
          " " +
          P(181, 112) +
          " " +
          P(180, 130) +
          "C" +
          P(179, 148) +
          " " +
          P(172, 164) +
          " " +
          P(161, 160) +
          "Z",
        "d fb",
      ) +
      // Comme de profil : l'ourlet de l'hélix, l'anthélix, la conque et l'entrée du conduit.
      path(
        "M" +
          P(165, 108) +
          "C" +
          P(174, 106) +
          " " +
          P(177, 122) +
          " " +
          P(176, 134) +
          "C" +
          P(175, 146) +
          " " +
          P(171, 156) +
          " " +
          P(165, 156) +
          "M" +
          P(166, 116) +
          "C" +
          P(171, 120) +
          " " +
          P(172, 132) +
          " " +
          P(169, 142) +
          "M" +
          P(163, 126) +
          "C" +
          P(168, 126) +
          " " +
          P(169, 142) +
          " " +
          P(163, 146),
        "d",
        ' style="stroke-width:.6"',
      ) +
      '<ellipse cx="' +
      n(at(m ? 180 - 164.5 : 164.5, 136)[0]) +
      '" cy="' +
      n(at(0, 136)[1]) +
      '" rx="' +
      n(1.6 * k) +
      '" ry="' +
      n(4.2 * k) +
      '" class="fi"/>'
    );
  };
  const N = (px, py) => {
    const q = at(px, py);
    return n(q[0]) + "," + n(q[1]);
  };
  const nose =
    "M" +
    N(86, 112) +
    "C" +
    N(85, 132) +
    " " +
    N(81, 141) +
    " " +
    N(83, 147) +
    "Q" +
    N(90, 152) +
    " " +
    N(97, 147) +
    "C" +
    N(99, 141) +
    " " +
    N(95, 132) +
    " " +
    N(94, 112);
  return {
    svg:
      rect(x + 50 * k, y + 196 * k, 80 * k, 66 * k, "o fb") +
      ear(false) +
      ear(true) +
      path(
        smooth(
          outline.map((p) => at(p[0], p[1])),
          true,
          0.5,
        ),
        "o fb",
      ) +
      path(nose, "c", ' style="stroke-width:.8"') +
      rect(x + 24 * k, y + 250 * k, 132 * k, 30 * k, "o fb", 5 * k) +
      line(x + 28 * k, y + 258 * k, x + 152 * k, y + 258 * k, "c") +
      rect(x + 82 * k, y - 2.2 * k, 16 * k, 3 * k, "fi") +
      rect(x + 82 * k, y + 279.2 * k, 16 * k, 3 * k, "fi"),
    at,
  };
}

/* ───────────────────────────── signal ───────────────────────────── */

/** Transformée de Fourier d'une réponse (complétée de zéros à size points) : { re, im, size }. */
export function spectrum(samples, size = 1024) {
  const re = new Float64Array(size / 2 + 1),
    im = new Float64Array(size / 2 + 1);
  for (let k = 0; k <= size / 2; k++)
    for (let i = 0; i < samples.length; i++) {
      const p = (-2 * Math.PI * k * i) / size;
      re[k] += samples[i] * Math.cos(p);
      im[k] += samples[i] * Math.sin(p);
    }
  return { re, im, size };
}
/**
 * La réponse CONTINUE entre ses échantillons (interpolation à bande limitée), au temps t en échantillons.
 * lowPassHz : ne garder que le grave (coupure douce autour de cette fréquence), rate étant la fréquence.
 */
export function waveform(spec, t, { lowPassHz = 0, rate = 48000 } = {}) {
  const { re, im, size } = spec;
  let v = 0;
  for (let k = 0; k <= size / 2; k++) {
    let w = k === 0 || k === size / 2 ? 1 : 2;
    if (lowPassHz) {
      const hz = (k * rate) / size,
        x = (hz - lowPassHz * 0.8) / (lowPassHz * 0.4);
      w *= x <= 0 ? 1 : x >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * x);
    }
    if (!w) continue;
    const p = (2 * Math.PI * k * t) / size;
    v += w * (re[k] * Math.cos(p) - im[k] * Math.sin(p));
  }
  return v / size;
}
