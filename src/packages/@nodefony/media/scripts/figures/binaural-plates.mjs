/**
 * Les planches de la documentation du binaural et de la tête artificielle, composées avec figures.mjs.
 * Module pur (ni Node ni DOM) : PLATES[nom](theme, lang, options) rend { svg, facts }.
 *
 * La géométrie (fronts d'onde, ombre de la tête, trajet qui contourne le crâne) est CALCULÉE.
 * Une planche ne porte que des lettres, des nombres et des unités ; les phrases vont dans la page.
 */
import * as F from "./figures.mjs";

/** Les seuls mots des planches : deux lettres, à traduire (L et R en anglais). */
const LABELS = { fr: { left: "G", right: "D" }, en: { left: "L", right: "R" } };
/** Un nombre écrit dans la langue de l'image : virgule en français, point en anglais, vrai signe moins. */
const number = (lang, v, digits = 0) =>
  v
    .toFixed(digits)
    .replace(".", lang === "fr" ? "," : ".")
    .replace("-", "−");
const SOUND_M_S = 343;

/** Dessin 1 — deux oreilles : une source à +90°, à 30 cm ; 1 carreau = 5 cm ; un front tous les 5 cm. */
function twoEars(theme, lang) {
  const W = 400,
    H = 275,
    u = 5;
  const frame = [12.5, 12.5, 387.5, 262.5];
  const g = F.headGeometry({ cx: 137.5, cy: 137.5, u });
  const S = [g.cx + 30 * u, g.cy];
  const right = F.soundPath(g, S, 1),
    left = F.soundPath(g, S, -1);
  const tip = (p) => {
    const a = p.points[p.points.length - 2],
      b = p.points[p.points.length - 1];
    return F.arrowHead(
      b[0],
      b[1],
      Math.atan2(b[1] - a[1], b[0] - a[0]),
      p === right ? "fs" : "fl",
      8,
      2.6,
    );
  };
  let s = F.grid(...frame, 5 * u);
  s += F.headTop(g, { labels: null });
  s += F.wavefronts({
    S,
    pitch: 5 * u,
    max: 420,
    clip: frame,
    obstacle: F.headObstacle(g, 0),
  });
  s += F.headTop(g, { labels: LABELS[lang], shoulders: false });
  s += F.path(F.polyline(left.points), "l") + tip(left);
  s += F.path(F.polyline(right.points), "s") + tip(right);
  s += F.source(S[0], S[1]);
  s += F.dimension(
    frame[2] - 12.5 - 10 * u,
    frame[3] - 12.5,
    frame[2] - 12.5,
    frame[3] - 12.5,
    -9,
    "10 cm",
    { gap: 0 },
  );
  s += F.number(1, S[0], S[1] - 8, -90, 22);
  s += F.number(2, g.right.duct[0] + 1, g.right.duct[1] - 4, -45, 30);
  s += F.number(3, g.left.duct[0] - 1, g.left.duct[1] - 4, -135, 30);
  const extraCm = (left.length - right.length) / u;
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "p1",
        title: "Une source à droite d'une tête vue de dessus",
        desc: "Les fronts d'onde partent de la source en cercles. L'oreille droite les reçoit en ligne droite ; pour l'oreille gauche, le son contourne le crâne.",
      },
      s,
    ),
    facts: { extraCm, extraMs: (extraCm / 100 / SOUND_M_S) * 1000 },
  };
}

/** Dessin 6 — vue de dessus : la source à l'azimut az, sur un rapporteur gradué tous les 5°. */
function topView(theme, lang, { az = 60, id = "p6" } = {}) {
  const W = 400,
    H = 335,
    u = 4;
  const cx = 200,
    cy = 166.5,
    R = 132;
  const g = F.headGeometry({ cx, cy, u });
  const [ux, uy] = F.azimuthVector(az);
  const S = [cx + 22 * u * ux, cy + 22 * u * uy];
  const right = F.soundPath(g, S, 1),
    left = F.soundPath(g, S, -1);
  const tip = (p, cls) => {
    const a = p.points[p.points.length - 2],
      b = p.points[p.points.length - 1];
    return F.arrowHead(
      b[0],
      b[1],
      Math.atan2(b[1] - a[1], b[0] - a[0]),
      cls,
      8,
      2.6,
    );
  };
  let s =
    '<clipPath id="' +
    id +
    '-clip"><circle cx="' +
    cx +
    '" cy="' +
    cy +
    '" r="' +
    (R - 1) +
    '"/></clipPath>';
  s += F.protractor({ cx, cy, r: R });
  s += F.headTop(g, { shoulders: true });
  s +=
    '<g clip-path="url(#' +
    id +
    '-clip)">' +
    F.wavefronts({
      S,
      pitch: 5 * u,
      max: 300,
      clip: [cx - R, cy - R, cx + R, cy + R],
      obstacle: F.headObstacle(g, 0),
    }) +
    "</g>";
  s += F.headTop(g, { shoulders: false });
  // L'axe 0° et le rayon de la source : lignes de construction ; l'angle : une cote en arc.
  s +=
    F.line(cx, cy - g.b - 2.4 * u, cx, cy - R, "c") +
    F.line(cx, cy, S[0], S[1], "c cd");
  const ra = 15 * u;
  if (Math.abs(az) >= 8) s += F.arcArrow(cx, cy, ra, 0, az);
  const [mx, my] = F.azimuthVector(Math.abs(az) < 8 ? -14 : az / 2);
  s += F.text(
    cx + (ra + 15) * mx,
    cy + (ra + 15) * my + 5,
    number(lang, az) + "°",
    { anchor: "middle", cls: "tb" },
  );
  s += F.path(F.polyline(left.points), "l") + tip(left, "fl");
  s += F.path(F.polyline(right.points), "s") + tip(right, "fs");
  s += F.source(S[0], S[1]);
  // Les lettres passent APRÈS les trajets : leur liseré les dégage quand le son arrive de leur côté.
  s +=
    F.text(g.left.tip[0] - 8, g.left.tip[1] + 9, LABELS[lang].left, {
      anchor: "end",
      cls: "tb tl",
    }) +
    F.text(g.right.tip[0] + 8, g.right.tip[1] + 9, LABELS[lang].right, {
      cls: "tb ts",
    });
  // Le numéro suit la source, posé le long du cercle, du côté opposé à l'axe 0°.
  const tangent = Math.round((az + (az >= 0 ? 90 : -90) - 90) / 45) * 45,
    tr = (tangent * Math.PI) / 180;
  s += F.number(
    1,
    S[0] + 8 * Math.cos(tr),
    S[1] + 8 * Math.sin(tr),
    tangent,
    12,
  );
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id,
        title:
          "Une source à " +
          az +
          "° sur un rapporteur, autour d'une tête vue de dessus",
        desc:
          "Le rapporteur est gradué tous les 5°, de −180° à 180°, 0° devant et les angles positifs à droite. La source est à " +
          az +
          "° : l'oreille droite la voit, le son contourne la tête pour atteindre la gauche.",
      },
      s,
    ),
    facts: { az },
  };
}

/** La tête artificielle : de face, de profil, en coupe à hauteur des oreilles, et l'oreille à la loupe. 1 mm = 0,62 unité. */
function dummyHead(theme, lang) {
  const W = 400,
    H = 462,
    k = 0.62;
  const fx = 26,
    px = 234,
    top = 34;
  const front = F.dummyHeadFront(fx, top, k),
    side = F.dummyHeadSide(px, top, k);
  const bottom = top + 280 * k;
  let s = F.grid(12.5, 12.5, 387.5, 449.5, 31.25);
  s += front.svg + side.svg;
  // Cotes hors tout publiées par le constructeur : 180 × 280 × 220 mm.
  s += F.dimension(fx, bottom, fx + 180 * k, bottom, 14, "180 mm");
  s += F.dimension(px, bottom, px + 220 * k, bottom, 14, "220 mm");
  s += F.dimension(fx + 180 * k, top, fx + 180 * k, bottom, 16, "280 mm", {
    gap: -50,
  });
  // Lettres : de face, la droite de la tête est à gauche de l'image.
  s +=
    F.text(fx - 3, top + 96 * k, LABELS[lang].right, {
      anchor: "middle",
      cls: "tb ts",
    }) +
    F.text(fx + 180 * k + 3, top + 96 * k, LABELS[lang].left, {
      anchor: "middle",
      cls: "tb tl",
    });
  // Le plan de coupe A–A, à hauteur des conduits.
  const ya = side.duct[1];
  s +=
    F.line(
      px - 8,
      ya,
      px + 220 * k + 8,
      ya,
      "c",
      ' stroke-dasharray="9 3 1.5 3"',
    ) +
    F.text(px - 11, ya + 5, "A", { anchor: "end", cls: "tm" }) +
    F.text(px + 220 * k + 11, ya + 5, "A", { cls: "tm" });
  // La coupe A–A, vue de dessus : crâne de 152 mm, 220 mm du nez à la nuque.
  const g = F.headGeometry({
    cx: 118,
    cy: 352,
    u: 10 * k,
    halfWidth: 7.6,
    halfLength: 10.1,
    nose: 1.6,
  });
  let cut = F.headTop(g, { shoulders: false, fill: "fb" });
  for (const e of [g.left, g.right]) {
    const y = e.duct[1],
      x0 = e.duct[0] + e.side * 0.05 * g.u,
      dir = -e.side,
      u = g.u;
    const x1 = e.duct[0] + dir * 2.6 * u;
    // Le conduit : une fente ouverte vers l'extérieur ; la capsule : au fond, membrane vers le conduit.
    cut += F.rect(
      Math.min(x0, x1),
      y - 0.28 * u,
      Math.abs(x1 - x0),
      0.56 * u,
      "fp",
    );
    cut += F.path(
      "M" +
        F.n(x0) +
        "," +
        F.n(y - 0.28 * u) +
        "H" +
        F.n(x1) +
        "M" +
        F.n(x0) +
        "," +
        F.n(y + 0.28 * u) +
        "H" +
        F.n(x1),
      "d",
      ' style="stroke-width:.6"',
    );
    cut += F.rect(
      Math.min(x1, x1 + dir * 1.7 * u),
      y - 0.75 * u,
      1.7 * u,
      1.5 * u,
      "d " + (e.side > 0 ? "fs" : "fh"),
      0.8,
      ' style="stroke-width:.6"',
    );
    cut += F.line(x1, y - 0.75 * u, x1, y + 0.75 * u, "d");
    cut += F.path(
      "M" +
        F.n(x1 + dir * 1.7 * u) +
        "," +
        F.n(y) +
        "H" +
        F.n(x1 + dir * 3.6 * u),
      "c",
    );
  }
  s += cut;
  s +=
    F.text(g.left.tip[0] - 8, g.left.tip[1] + 9, LABELS[lang].left, {
      anchor: "end",
      cls: "tb tl",
    }) +
    F.text(g.right.tip[0] + 8, g.right.tip[1] + 9, LABELS[lang].right, {
      cls: "tb ts",
    });
  s += F.text(g.cx, g.cy + g.b + 24, "A – A", { anchor: "middle", cls: "tm" });
  // La loupe : l'oreille droite de la coupe, agrandie 2,6 fois.
  const zoom = 2.6,
    lx = 303,
    ly = 352,
    lr = 68,
    fx0 = g.right.duct[0] - 0.9 * g.u,
    fy0 = g.right.duct[1] + 0.5 * g.u;
  s +=
    F.circle(fx0, fy0, lr / zoom, "c") +
    F.line(
      fx0 + (lr / zoom) * 0.5,
      fy0 - (lr / zoom) * 0.87,
      lx - lr * 0.5,
      ly - lr * 0.87,
      "c",
    ) +
    F.line(
      fx0 + (lr / zoom) * 0.5,
      fy0 + (lr / zoom) * 0.87,
      lx - lr * 0.5,
      ly + lr * 0.87,
      "c",
    );
  s +=
    '<clipPath id="pk-loupe"><circle cx="' +
    lx +
    '" cy="' +
    ly +
    '" r="' +
    lr +
    '"/></clipPath>' +
    F.circle(lx, ly, lr, "fp") +
    '<g clip-path="url(#pk-loupe)"><g transform="translate(' +
    F.n(lx - fx0 * zoom) +
    " " +
    F.n(ly - fy0 * zoom) +
    ") scale(" +
    zoom +
    ')" class="zoom">' +
    cut +
    "</g></g>" +
    F.circle(lx, ly, lr, "c", ' style="stroke-width:1"');
  const Z = (x, y) => [lx + (x - fx0) * zoom, ly + (y - fy0) * zoom];
  const cap = Z(g.right.duct[0] - 3.4 * g.u, g.right.duct[1] - 0.75 * g.u),
    duct = Z(g.right.duct[0] - 1.2 * g.u, g.right.duct[1] - 0.28 * g.u),
    pin = Z(g.right.outer[14][0], g.right.outer[14][1]);
  s += F.number(1, side.duct[0] - 14 * k, side.duct[1] - 22 * k, -135, 26);
  s += F.number(1, pin[0], pin[1], -45, 14);
  s += F.number(2, duct[0], duct[1], -90, 30);
  s += F.number(3, cap[0], cap[1], -135, 26);
  s += F.number(4, px + 150 * k, top + 266 * k, 0, 26);
  s += F.number(5, fx + 90 * k, top - 2, -45, 14);
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "pk",
        title: "La tête artificielle de face, de profil et en coupe",
        desc: "De face et de profil : une tête sobre sur un socle, 180 mm de large, 280 mm de haut, 220 mm de profondeur, avec deux pavillons moulés. En coupe à hauteur des oreilles, puis à la loupe : derrière chaque pavillon, un court conduit mène à un micro.",
      },
      s,
    ),
    facts: {},
  };
}

/**
 * La mesure : la tête au centre d'un arc de haut-parleurs, vue de côté, À L'ÉCHELLE (1,2 m du centre de
 * la tête aux haut-parleurs ; 1 mm = 0,115 unité). Douze hauteurs sont dessinées, de −75° à 90° par pas
 * de 15° : celles que l'article donne. La tête tourne sur son pied entre deux séries.
 */
function measurement(theme, lang) {
  const W = 400,
    H = 338,
    k = 0.115,
    cx = 150,
    cy = 176,
    R = 1200 * k;
  let s = F.grid(12.5, 12.5, 387.5, 325.5, 31.3);
  // L'arc et ses graduations tous les 5°.
  let arc = "",
    ticks = "";
  for (let el = -75; el <= 90; el += 5) {
    const c = Math.cos((el * Math.PI) / 180),
      q = -Math.sin((el * Math.PI) / 180);
    arc += (el === -75 ? "M" : "L") + F.n(cx + R * c) + "," + F.n(cy + R * q);
    ticks +=
      "M" +
      F.n(cx + (R - (el % 15 === 0 ? 6 : 3)) * c) +
      "," +
      F.n(cy + (R - (el % 15 === 0 ? 6 : 3)) * q) +
      "L" +
      F.n(cx + R * c) +
      "," +
      F.n(cy + R * q);
  }
  s += F.path(arc + ticks, "c");
  // Le pied et le plateau tournant.
  const side = F.dummyHeadSide(cx - 94 * k, cy - 134 * k, k);
  const foot = cy + 146 * k;
  s +=
    F.line(cx, foot, cx, 314, "o") +
    '<ellipse cx="' +
    cx +
    '" cy="316" rx="18" ry="3.5" class="d fsh"/>';
  // La rotation : une flèche courbe autour du pied, loin de l'arc.
  s +=
    F.path("M" + (cx - 15) + ",262 A15,5 0 0 0 " + (cx + 15) + ",262", "c") +
    F.arrowHead(cx + 15, 262, -Math.PI / 2 + 0.2, "fc");
  s += side.svg;
  for (let el = -75; el <= 90; el += 15) {
    const c = Math.cos((el * Math.PI) / 180),
      q = -Math.sin((el * Math.PI) / 180);
    s += F.speakerTop(
      cx + (R + 7) * c,
      cy + (R + 7) * q,
      180 - el,
      13,
      el === 0 ? "fs" : "fp",
    );
    if (el % 45 === 0 || el === -75)
      s += F.text(
        cx + (R + 22) * c + (el === 90 ? 14 : el === -75 ? 12 : 0),
        cy + (R + 22) * q + (el === -75 ? -6 : 5),
        number(lang, el) + "°",
        { cls: "tm" },
      );
  }
  // Le haut-parleur qui sonne, son rayon, sa cote.
  s +=
    F.line(cx + 16, cy, cx + R - 8, cy, "s") +
    F.arrowHead(cx + 16, cy, Math.PI, "fs", 8, 2.6);
  s += F.text(cx + R / 2 + 8, cy - 7, lang === "fr" ? "1,2 m" : "1.2 m", {
    anchor: "middle",
    cls: "tb",
  });
  s += F.number(1, cx - 6, cy - 14, -135, 30);
  s += F.number(
    2,
    cx + (R + 16) * Math.cos(Math.PI / 6),
    cy - (R + 16) * Math.sin(Math.PI / 6),
    0,
    22,
  );
  s += F.number(3, cx - 15, 262, 180, 24);
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "pm",
        title:
          "La tête artificielle au centre d'un arc de haut-parleurs, vue de côté",
        desc: "La tête est sur un pied qui tourne. Des haut-parleurs sont rangés sur un arc à 1,2 m du centre de la tête, de −75° à 90° de hauteur. Celui qui est à hauteur d'oreille sonne vers la tête.",
      },
      s,
    ),
    facts: {},
  };
}

/** Dessin 2 — le pavillon : une tête de profil, la même source devant, au-dessus et derrière, à égale distance de l'oreille. */
function pinna(theme) {
  const W = 400,
    H = 262,
    k = 0.5,
    frame = [12.5, 12.5, 387.5, 249.5];
  const head = F.dummyHeadSide(146, 84, k, { fill: "fk", base: false });
  const [ex, ey] = head.duct,
    R = 104;
  let s = F.grid(...frame, 25);
  const places = [
    [R, 0, 0, 45, 14],
    [0, -R, -90, 0, 16],
    [-R, 0, 180, -135, 14],
  ];
  s += head.svg;
  places.forEach(([dx, dy, angle, dir, len], i) => {
    const S = [ex + dx, ey + dy],
      a = ((angle + 180) * Math.PI) / 180;
    s += F.wavefronts({ S, pitch: 11, max: 34, clip: frame });
    s +=
      F.flow(
        [
          [S[0] + 9 * Math.cos(a), S[1] + 9 * Math.sin(a)],
          [ex - 15 * Math.cos(a), ey - 15 * Math.sin(a)],
        ],
        i === 0 ? "s" : "s1",
        "fs",
      ) + F.source(S[0], S[1]);
    s += F.number(
      i + 1,
      S[0] + 6 * Math.cos((dir * Math.PI) / 180),
      S[1] + 6 * Math.sin((dir * Math.PI) / 180),
      dir,
      len,
    );
  });
  s += F.path(
    "M" +
      F.n(ex + R) +
      "," +
      F.n(ey) +
      "A" +
      R +
      "," +
      R +
      " 0 0 0 " +
      F.n(ex - R) +
      "," +
      F.n(ey),
    "c cd",
  );
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "p2",
        title:
          "Une tête de profil et trois places de la même source : devant, au-dessus, derrière",
        desc: "Les trois sources sont à la même distance de l'oreille, sur un arc. Le son de chacune rencontre le pavillon sous un angle différent.",
      },
      s,
    ),
    facts: {},
  };
}

/** Dessin 3 — au casque : les sons dans la tête (stéréo), ou autour (binaural). */
function inOrAround(theme, lang) {
  const W = 400,
    H = 216,
    u = 3.6;
  const a = F.headGeometry({ cx: 104, cy: 112, u }),
    b = F.headGeometry({ cx: 292, cy: 112, u });
  let s = "";
  for (const g of [a, b])
    s += F.headTop(g, { shoulders: false, cross: false }) + F.headphonesTop(g);
  const y = a.cy + 0.9 * u;
  for (const dx of [-15, 0, 15])
    s +=
      F.circle(a.cx + dx, y, 3.2, "fs") +
      F.circle(a.cx + dx, y, 5.4, "s1 ", ' style="stroke-width:.8"');
  s += F.circle(b.cx, b.cy, 84, "c cd");
  for (const az of [-112, -42, 18, 76, 150]) {
    const [ux, uy] = F.azimuthVector(az);
    s += F.source(b.cx + 84 * ux, b.cy + 84 * uy);
  }
  s +=
    F.text(a.cx - a.a - 4.2 * u, y + 24, LABELS[lang].left, {
      anchor: "middle",
      cls: "tb tl",
    }) +
    F.text(a.cx + a.a + 4.2 * u, y + 24, LABELS[lang].right, {
      anchor: "middle",
      cls: "tb ts",
    });
  s += F.tag(1, 23, 23) + F.tag(2, 199, 23);
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "p3",
        title:
          "Deux têtes au casque : les sons dans la tête, puis autour de la tête",
        desc: "À gauche, trois sons sont alignés dans la tête, entre les oreilles. À droite, cinq sons sont répartis sur un cercle autour de la tête.",
      },
      s,
    ),
    facts: {},
  };
}

/** Dessin 5 — le chemin du signal : deux voix encodées, une scène de 16 canaux, 2 canaux directs, un bus de 18, un décodeur, le casque. */
function signalPath(theme) {
  const W = 400,
    H = 252;
  let s = "";
  s +=
    F.flow([
      [36, 62],
      [70, 62],
    ]) +
    F.flow([
      [36, 127],
      [70, 127],
    ]);
  s +=
    F.source(28, 62) +
    F.source(28, 127) +
    F.circle(23, 208, 3.2, "fs") +
    F.circle(33, 208, 3.2, "fs");
  s += F.block(70, 46, 50, 32, "×16") + F.block(70, 111, 50, 32, "×16");
  s += F.path("M95,86V80M95,103V109", "v") + F.command(95, 94.5);
  s +=
    F.path("M120,62H160V127H120", "d") +
    F.circle(160, 94.5, 2.2, "fi") +
    F.flow([
      [160, 94.5],
      [213, 94.5],
    ]) +
    F.channels(188, 94.5, "16");
  s +=
    F.flow([
      [40, 208],
      [213, 208],
    ]) + F.channels(126, 208, "2");
  s += F.rect(213, 82, 4.5, 138, "fi", 1);
  s +=
    F.flow([
      [217.5, 151],
      [262, 151],
    ]) + F.channels(240, 151, "18");
  s += F.block(262, 131, 58, 40, "2 × 16");
  s +=
    F.flow([
      [320, 151],
      [346, 151],
    ]) + F.channels(332, 151, "2");
  const g = F.headGeometry({ cx: 372, cy: 150, u: 1.9 });
  s += F.headTop(g, { shoulders: false, cross: false }) + F.headphonesTop(g);
  s +=
    F.number(1, 28, 53, -90, 10) +
    F.number(2, 95, 46, -90, 8) +
    F.number(3, 150, 62, -90, 10) +
    F.number(4, 70, 214, 90, 8) +
    F.number(5, 291, 131, -90, 12) +
    F.number(6, 372, 172, 90, 12) +
    F.number(7, 88, 94.5, 180, 22);
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "p5",
        title: "Le trajet du signal, des voix au casque",
        desc: "Deux voix passent chacune par un encodeur de 16 gains et s'additionnent dans 16 canaux. Une musique stéréo ajoute 2 canaux directs. Le bus de 18 canaux entre dans un décodeur unique, dont sortent 2 canaux pour le casque. Une commande, en pointillé, n'agit que sur les encodeurs.",
      },
      s,
    ),
    facts: {},
  };
}

/** Dessin 7 — quand l'employer : oui au casque, non sur des enceintes ; un mix, deux sorties. */
function when(theme, lang) {
  const W = 400,
    H = 336,
    u = 3.2;
  const a = F.headGeometry({ cx: 100, cy: 92, u }),
    b = F.headGeometry({ cx: 300, cy: 104, u });
  let s = F.headTop(a, { shoulders: false, cross: false }) + F.headphonesTop(a);
  const ya = a.cy + 0.9 * u;
  s +=
    F.flow(
      [
        [20, ya],
        [a.cx - a.a - 4 * u, ya],
      ],
      "l",
      "fl",
    ) +
    F.flow(
      [
        [180, ya],
        [a.cx + a.a + 4 * u, ya],
      ],
      "s",
      "fs",
    );
  s +=
    F.text(34, ya - 9, LABELS[lang].left, { anchor: "middle", cls: "tb tl" }) +
    F.text(166, ya - 9, LABELS[lang].right, { anchor: "middle", cls: "tb ts" });
  s += F.tag(1, 23, 23) + F.check(46, 23);
  // Deux enceintes devant la tête : chaque oreille reçoit AUSSI l'enceinte d'en face (en rouge).
  const speakers = [
    [264, 34, -1],
    [336, 34, 1],
  ];
  s += F.headTop(b, { shoulders: false, cross: false, labels: LABELS[lang] });
  for (const [x, y, side] of speakers) {
    const own = F.soundPath(b, [x, y + 9], side),
      cross = F.soundPath(b, [x, y + 9], -side);
    const end = (p, cls) => {
      const q = p.points[p.points.length - 2],
        e = p.points[p.points.length - 1];
      return F.arrowHead(
        e[0],
        e[1],
        Math.atan2(e[1] - q[1], e[0] - q[0]),
        cls,
        7,
        2.3,
      );
    };
    s += F.path(F.polyline(cross.points), "a") + end(cross, "fa");
    s +=
      F.path(F.polyline(own.points), side > 0 ? "s" : "l") +
      end(own, side > 0 ? "fs" : "fl");
    s += F.speakerTop(
      x,
      y,
      (Math.atan2(b.cy - y, b.cx - x) * 180) / Math.PI,
      17,
    );
  }
  s += F.tag(2, 213, 23) + F.warning(237, 24);
  // Un mix, deux sorties en même temps.
  s +=
    F.block(22, 232, 52, 46) +
    F.path("M35,241V269M48,241V269M61,241V269", "c") +
    F.path("M31,249H39M44,261H52M57,246H65", "o", ' style="stroke-width:2"');
  s +=
    F.flow([
      [74, 246],
      [112, 246],
      [112, 206],
      [196, 206],
    ]) +
    F.flow([
      [74, 264],
      [112, 264],
      [112, 298],
      [196, 298],
    ]);
  const c = F.headGeometry({ cx: 246, cy: 208, u: 1.5 }),
    d = F.headGeometry({ cx: 246, cy: 298, u: 1.9 });
  s += F.headTop(c, { shoulders: false, cross: false });
  for (const az of [0, -30, 30, -110, 110]) {
    const [ux, uy] = F.azimuthVector(az);
    s += F.speakerTop(
      c.cx + 36 * ux,
      c.cy + 36 * uy,
      (Math.atan2(-uy, -ux) * 180) / Math.PI,
      10,
    );
  }
  s += F.headTop(d, { shoulders: false, cross: false }) + F.headphonesTop(d);
  s +=
    F.number(3, 48, 232, -90, 10) +
    F.number(4, 290, 208, 0, 18) +
    F.number(5, 274, 298, 0, 34);
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "p7",
        title:
          "Le binaural : oui au casque, non sur des enceintes ; un mix, deux sorties",
        desc: "Au casque, chaque oreille ne reçoit que son canal. Devant deux enceintes, chaque oreille reçoit aussi l'enceinte d'en face : ces trajets croisés sont en rouge. En bas, un même mix part vers cinq enceintes et vers un casque.",
      },
      s,
    ),
    facts: {},
  };
}

/** Dessin 8 — quatre limites : devant ou derrière, la hauteur, une autre tête que la tienne, pas de suivi de la tête. */
function limits(theme) {
  const W = 400,
    H = 316,
    u = 2.6;
  let s = F.path("M200,14V302M14,158H386", "g", ' style="stroke-width:.8"');
  // 1 : devant ou derrière.
  const a = F.headGeometry({ cx: 100, cy: 84, u });
  s +=
    F.headTop(a, { shoulders: false, cross: false }) +
    F.source(100, 22) +
    F.ghost(100, 146) +
    F.arcArrow(100, 84, 62, 14, 166, "c", "fc", true) +
    F.text(172, 89, "?", { cls: "tb" });
  // 2 : la hauteur.
  const p = F.dummyHeadSide(262, 44, 0.3, { fill: "fk", base: false }),
    [ex, ey] = p.duct,
    R = 66;
  const P = (el) => [
    ex + R * Math.cos((el * Math.PI) / 180),
    ey - R * Math.sin((el * Math.PI) / 180),
  ];
  s +=
    p.svg +
    F.path(
      "M" +
        F.n(P(66)[0]) +
        "," +
        F.n(P(66)[1]) +
        "A" +
        R +
        "," +
        R +
        " 0 0 1 " +
        F.n(P(-6)[0]) +
        "," +
        F.n(P(-6)[1]),
      "c",
    ) +
    F.arrowHead(P(66)[0], P(66)[1], Math.PI + 0.42, "fc") +
    F.arrowHead(P(-6)[0], P(-6)[1], Math.PI / 2 + 0.1, "fc");
  s +=
    F.ghost(...P(58)) +
    F.ghost(...P(2)) +
    F.source(...P(30)) +
    F.text(P(30)[0] + 14, P(30)[1] + 5, "?", { cls: "tb" });
  // 3 : la tête mesurée n'est pas la tienne.
  const m = F.headGeometry({
      cx: 58,
      cy: 236,
      u: 2.5,
      halfWidth: 7.6,
      halfLength: 10.1,
      nose: 1.6,
    }),
    y = F.headGeometry({
      cx: 146,
      cy: 236,
      u: 2.5,
      halfWidth: 8.3,
      halfLength: 9.1,
      nose: 2.2,
    });
  s +=
    F.headTop(m, { shoulders: false, cross: false, fill: "fb", mics: true }) +
    F.headTop(y, { shoulders: false, cross: false }) +
    F.text(102, 242, "≠", { anchor: "middle", cls: "tb", size: 18 });
  // 4 : pas de suivi : la tête tourne, la source tourne avec elle.
  const t = F.headGeometry({ cx: 300, cy: 244, u }),
    turn = 40;
  const [sx, sy] = F.azimuthVector(turn);
  s +=
    '<g transform="rotate(' +
    turn +
    ' 300 244)">' +
    F.headTop(t, { shoulders: false, cross: false }) +
    F.headphonesTop(t) +
    "</g>";
  s +=
    F.ghost(300, 244 - 62) +
    F.source(300 + 62 * sx, 244 + 62 * sy) +
    F.arcArrow(300, 244, 62, 8, turn - 8, "c", "fc") +
    F.arcArrow(300, 244, 40, 150, 190, "d", "fi");
  s +=
    F.tag(1, 23, 25) +
    F.tag(2, 213, 25) +
    F.tag(3, 23, 173) +
    F.tag(4, 213, 173);
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "p8",
        title: "Quatre limites du binaural, en quatre vignettes",
        desc: "Une : une source devant et son double derrière, avec un point d'interrogation. Deux : de profil, une source en hauteur et deux doubles, plus haut et plus bas. Trois : la tête mesurée, avec ses micros, et une autre tête, différente. Quatre : la tête tourne, la source tourne avec elle au lieu de rester à sa place.",
      },
      s,
    ),
    facts: {},
  };
}

/** Dessin 9 — écoute : le casque dans le bon sens, puis quatre scènes à écouter. */
function listen(theme, lang) {
  const W = 400,
    H = 396,
    u = 2;
  const h = F.headGeometry({ cx: 200, cy: 70, u: 3.6 }),
    yh = h.cy + 0.9 * 3.6;
  let s = F.headTop(h, { shoulders: false, cross: false }) + F.headphonesTop(h);
  s +=
    F.text(h.cx - h.a - 4.4 * 3.6 - 6, yh + 5, LABELS[lang].left, {
      anchor: "end",
      cls: "tb tl",
    }) +
    F.text(h.cx + h.a + 4.4 * 3.6 + 6, yh + 5, LABELS[lang].right, {
      cls: "tb ts",
    });
  s +=
    F.tag(1, 23, 23) +
    F.check(46, 23) +
    F.path(
      "M14,134H386M200,134V382M14,258H386",
      "g",
      ' style="stroke-width:.8"',
    );
  const cells = [
      [105, 198],
      [295, 198],
      [105, 322],
      [295, 322],
    ],
    R = 46;
  cells.forEach(([cx, cy], i) => {
    const g = F.headGeometry({ cx, cy, u });
    s +=
      F.circle(cx, cy, R, "c cd") +
      F.headTop(g, { shoulders: false, cross: false });
    const at = (az, r = R) => {
      const [ux, uy] = F.azimuthVector(az);
      return [cx + r * ux, cy + r * uy];
    };
    if (i === 0) s += F.source(...at(0));
    if (i === 1)
      s += F.source(...at(35)) + F.arcArrow(cx, cy, R + 13, 48, 150, "c", "fc");
    if (i === 2)
      for (const az of [-60, -30, 0, 30, 60]) s += F.source(...at(az));
    if (i === 3) {
      for (const az of [0, -30, 30, -90, 90, -135, 135]) {
        const [x, y] = at(az);
        s += F.speakerTop(
          x,
          y,
          (Math.atan2(cy - y, cx - x) * 180) / Math.PI,
          10,
        );
      }
      s += F.arcArrow(cx, cy, R + 14, 150, 210, "c", "fc");
    }
    s += F.tag(i + 2, i % 2 ? 213 : 23, i < 2 ? 151 : 275);
  });
  return {
    svg: F.figure(
      {
        width: W,
        height: H,
        theme,
        id: "p9",
        title: "Le casque dans le bon sens, puis quatre scènes à écouter",
        desc: "En haut, une tête vue de dessus avec un casque, côté gauche sur l'oreille gauche. Dessous, quatre vues de dessus : une source devant ; une source qui tourne ; cinq sources en arc devant ; sept enceintes autour de la tête, la scène qui tourne.",
      },
      s,
    ),
    facts: {},
  };
}

/** Les planches, par nom : (theme, lang, options) => { svg, facts }. */
export const PLATES = {
  "two-ears": twoEars,
  pinna,
  "inside-or-around": inOrAround,
  measurement,
  "signal-path": signalPath,
  "top-view": topView,
  when,
  limits,
  listening: listen,
  "dummy-head": dummyHead,
};
