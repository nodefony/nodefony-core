#!/usr/bin/env node
/**
 * Les deux planches de la page « Caler une enceinte de rappel » : les distances (enceinte principale,
 * rappel, auditeur) et le champ d'une enceinte seule comparé à celui d'une ligne, vu de côté.
 *
 * Le champ est CALCULÉ : somme de sources ponctuelles (p = Σ e^(−jkr) / r) ; un front d'onde est le lieu
 * où la phase de cette somme vaut zéro (carrés marchants sur la partie imaginaire) ; le NIVEAU est le
 * fond coloré, à la même échelle dans les deux vues (un PNG calculé ici, embarqué dans le SVG).
 * La distance de transition cotée suit Urban, Heil et Bauman (JAES 51(10), 2003).
 *
 * Module pur : build.mjs lit sa table images.
 */
import { crc32, deflateSync } from "node:zlib";
import * as F from "./figures.mjs";

/** Vitesse du son dans l'air sec, en m/s : √(γ·R·T / M). 331,3 m/s à 0 °C, 343,2 m/s à 20 °C. */
export const speedOfSound = (celsius) =>
  Math.sqrt((1.4 * 8.314462 * (celsius + 273.15)) / 0.0289647);
/** Distance de transition entre champ proche et champ lointain (Urban, Heil, Bauman, 2003), en m. */
export const borderDistance = (kHz, height) => {
  const x = 3 * kHz * height;
  return x <= 1 ? 0 : 1.5 * kHz * height * height * Math.sqrt(1 - 1 / (x * x));
};

const SPEED = speedOfSound(20);
const HEIGHT = 6,
  COUNT = 16,
  FREQUENCY = 250;

/** Les sources d'une ligne verticale centrée en (0, 0) : count sources ponctuelles sur la hauteur. */
const lineSources = (height, count) =>
  Array.from({ length: count }, (_, i) => ((i + 0.5) / count - 0.5) * height);
/** Pression complexe en (x, z), somme des sources placées en (0, zs), chacune de poids weight. */
function pressure(zs, weight, k, x, z) {
  let re = 0,
    im = 0;
  for (const zi of zs) {
    const r = Math.hypot(x, z - zi);
    re += Math.cos(k * r) / r;
    im -= Math.sin(k * r) / r;
  }
  return [re * weight, im * weight];
}

/**
 * Les fronts d'onde (phase nulle) d'un champ, par carrés marchants. Rend des polylignes rangées par classe
 * de niveau : { level (dB au-dessus de reference), points [[x, z]…] }.
 */
function fronts(field, { x0, x1, z0, z1, step, reference, classes }) {
  const nx = Math.round((x1 - x0) / step),
    nz = Math.round((z1 - z0) / step);
  const re = [],
    im = [];
  for (let j = 0; j <= nz; j++) {
    re.push([]);
    im.push([]);
    for (let i = 0; i <= nx; i++) {
      const [a, b] = field(x0 + i * step, z0 + j * step);
      re[j].push(a);
      im[j].push(b);
    }
  }
  const buckets = classes.map(() => []);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const c = [
          [i, j],
          [i + 1, j],
          [i + 1, j + 1],
          [i, j + 1],
        ],
        v = c.map(([a, b]) => im[b][a]),
        r = c.map(([a, b]) => re[b][a]);
      if (r.reduce((a, b) => a + b, 0) <= 0) continue; // phase π : ce n'est pas le front
      const cuts = [];
      for (let e = 0; e < 4; e++) {
        const a = v[e],
          b = v[(e + 1) % 4];
        if (a < 0 !== b < 0) {
          const t = a / (a - b),
            p = c[e],
            q = c[(e + 1) % 4];
          cuts.push([
            x0 + (p[0] + t * (q[0] - p[0])) * step,
            z0 + (p[1] + t * (q[1] - p[1])) * step,
          ]);
        }
      }
      if (cuts.length !== 2) continue;
      const magnitude =
        c.reduce((s, [a, b]) => s + Math.hypot(re[b][a], im[b][a]), 0) / 4;
      const level = 20 * Math.log10(magnitude / reference);
      const k = classes.findIndex((floor) => level >= floor);
      if (k >= 0) buckets[k].push(cuts);
    }
  // Chaîne les segments d'une même classe en polylignes.
  const key = (p) => Math.round(p[0] * 1000) + ":" + Math.round(p[1] * 1000);
  return buckets.map((segments, index) => {
    const ends = new Map();
    segments.forEach((s, i) => {
      for (const p of s) {
        const kk = key(p);
        if (!ends.has(kk)) ends.set(kk, []);
        ends.get(kk).push(i);
      }
    });
    const used = new Set(),
      lines = [];
    const grow = (line, forward) => {
      for (;;) {
        const tip = forward ? line[line.length - 1] : line[0];
        const next = (ends.get(key(tip)) ?? []).find((i) => !used.has(i));
        if (next === undefined) return;
        used.add(next);
        const [a, b] = segments[next],
          other = key(a) === key(tip) ? b : a;
        if (forward) line.push(other);
        else line.unshift(other);
      }
    };
    segments.forEach((s, i) => {
      if (used.has(i)) return;
      used.add(i);
      const line = [s[0], s[1]];
      grow(line, true);
      grow(line, false);
      lines.push(line);
    });
    return { index, lines };
  });
}

const french = (v, digits = 0) =>
  v.toFixed(digits).replace(".", ",").replace("-", "−");

/** Un PNG RGBA minimal (sans dépendance) : le fond de niveau, embarqué dans le SVG en data: — aucune ressource externe. */
function png(width, height, rgba) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "ascii"), body]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(typed) >>> 0);
    return Buffer.concat([head, typed, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** L'échelle du fond de niveau, la même dans les deux vues : de LEVEL_MIN à LEVEL_MAX dB au-dessus du niveau lointain. */
const LEVEL_MIN = -6,
  LEVEL_MAX = 24,
  LEVEL_OPACITY = { light: 0.5, dark: 0.62 };

/** Planche 1 — vue de côté, à l'échelle : une enceinte seule, puis une ligne de 6 m, à 250 Hz. */
function fieldPlate(theme) {
  const W = 400,
    H = 352,
    S = 9; // 9 unités par mètre
  const k = (2 * Math.PI * FREQUENCY) / SPEED,
    span = 14,
    reach = 35;
  const xs = 62,
    x1 = xs + reach * S,
    panels = [18, 172],
    ph = span * S;
  const zs = lineSources(HEIGHT, COUNT),
    border = borderDistance(FREQUENCY / 1000, HEIGHT);
  const reference = COUNT / reach; // même niveau lointain pour les deux : celui de la fin de la planche, dans l'axe
  const tone = F.TONES[theme].sound,
    rgb = [1, 3, 5].map((i) => parseInt(tone.slice(i, i + 2), 16));
  let s = "";
  const draw = (field, y0, id) => {
    const cy = y0 + ph / 2;
    // Le fond : le niveau, un point tous les 25 cm, lissé par le navigateur à l'affichage.
    const cell = 0.25,
      nx = Math.round(reach / cell),
      nz = Math.round(span / cell),
      pixels = Buffer.alloc(nx * nz * 4);
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const [re, im] = field((i + 0.5) * cell, span / 2 - (j + 0.5) * cell);
        const level = 20 * Math.log10(Math.hypot(re, im) / reference);
        const t = Math.min(
          1,
          Math.max(0, (level - LEVEL_MIN) / (LEVEL_MAX - LEVEL_MIN)),
        );
        pixels.set(
          [rgb[0], rgb[1], rgb[2], Math.round(255 * LEVEL_OPACITY[theme] * t)],
          (j * nx + i) * 4,
        );
      }
    let g =
      '<clipPath id="' +
      id +
      '"><rect x="' +
      xs +
      '" y="' +
      y0 +
      '" width="' +
      (x1 - xs) +
      '" height="' +
      ph +
      '"/></clipPath><g clip-path="url(#' +
      id +
      ')">';
    g +=
      '<image x="' +
      xs +
      '" y="' +
      y0 +
      '" width="' +
      (x1 - xs) +
      '" height="' +
      ph +
      '" preserveAspectRatio="none" href="data:image/png;base64,' +
      png(nx, nz, pixels).toString("base64") +
      '"/>';
    // Les fronts : un trait continu, de la même épaisseur dans les deux vues. Sous −14 dB (les creux d'interférence), la phase n'a plus de sens : pas de trait.
    let d = "";
    for (const { lines } of fronts(field, {
      x0: 0.125,
      x1: reach,
      z0: -span / 2,
      z1: span / 2,
      step: 0.125,
      reference,
      classes: [-14],
    }))
      for (const line of lines) {
        if (line.length < 4) continue;
        const points = line.map(([x, z]) => [xs + x * S, cy - z * S]),
          kept = [points[0]];
        for (let i = 1; i < points.length - 1; i++)
          if (
            Math.hypot(
              points[i][0] - kept[kept.length - 1][0],
              points[i][1] - kept[kept.length - 1][1],
            ) >= 1.6
          )
            kept.push(points[i]);
        kept.push(points[points.length - 1]);
        d += "M" + kept.map(([x, y]) => F.n(x) + "," + F.n(y)).join("L");
      }
    return g + F.path(d, "wf") + "</g>";
  };
  for (const y0 of panels) s += F.grid(xs - 45, y0, x1, y0 + ph, 45 / 2);
  // 1 : une enceinte seule, du même poids que toute la ligne.
  const c1 = panels[0] + ph / 2,
    c2 = panels[1] + ph / 2;
  s += draw((x, z) => pressure([0], COUNT, k, x, z), panels[0], "o1-clip");
  s += F.speakerTop(xs - 5, c1, 0, 13);
  // 2 : la ligne de 16 enceintes, accrochée.
  s += draw((x, z) => pressure(zs, 1, k, x, z), panels[1], "o2-clip");
  const top = c2 - (HEIGHT / 2) * S,
    unit = (HEIGHT / COUNT) * S;
  s += F.line(xs - 3.5, panels[1], xs - 3.5, top, "c");
  for (let i = 0; i < COUNT; i++)
    s += F.rect(xs - 7, top + i * unit + 0.35, 7, unit - 0.7, "fi", 0.6);
  s += F.dimension(
    xs - 7,
    top,
    xs - 7,
    top + HEIGHT * S,
    -12,
    french(HEIGHT) + " m",
  );
  // 3 : la distance de transition de l'article, à 250 Hz.
  const xb = xs + border * S;
  s += F.line(xb, panels[1], xb, panels[1] + ph, "c cd");
  s += F.axis({
    x: xs,
    y: panels[1] + ph + 8,
    length: reach * S,
    min: 0,
    max: reach,
    minor: 5,
    major: 10,
    label: 10,
    format: (v) => french(v) + (v === 30 ? " m" : ""),
  }).svg;
  // L'échelle du fond, entre les deux vues.
  const bx = 252,
    by = panels[0] + ph + 10,
    bw = 78;
  s +=
    '<linearGradient id="o1-scale"><stop offset="0" stop-color="' +
    tone +
    '" stop-opacity="0"/><stop offset="1" stop-color="' +
    tone +
    '" stop-opacity="' +
    LEVEL_OPACITY[theme] +
    '"/></linearGradient>';
  s +=
    '<rect x="' +
    bx +
    '" y="' +
    by +
    '" width="' +
    bw +
    '" height="8" fill="url(#o1-scale)"/>' +
    F.rect(bx, by, bw, 8, "c", 0);
  s +=
    F.text(bx - 5, by + 9, french(LEVEL_MIN), { anchor: "end", cls: "tm" }) +
    F.text(bx + bw + 5, by + 9, "+" + LEVEL_MAX + " dB", { cls: "tm" });
  s +=
    F.number(1, xs - 5, c1 - 9, -90, 14) +
    F.number(2, xs - 3.5, top + HEIGHT * S + 2, 90, 12) +
    F.number(3, xb, panels[1] + 2, -90, 8);
  return F.figure(
    {
      width: W,
      height: H,
      theme,
      id: "o1",
      title:
        "Vue de côté : les fronts d'onde et le niveau d'une enceinte seule, puis d'une ligne d'enceintes de 6 m, à 250 Hz",
      desc:
        "En haut, une enceinte seule : ses fronts d'onde sont des cercles, et le fond, qui donne le niveau, pâlit vite avec la distance, vers le haut comme vers le bas. En bas, une ligne de 16 enceintes haute de 6 m : devant elle les fronts sont presque droits et le fond garde sa teinte dans une bande de la hauteur de la ligne ; plus loin les fronts se courbent. Un trait vertical marque la distance de transition, à " +
        french(border) +
        " m. Une échelle donne le niveau du fond, de −6 à +24 dB.",
    },
    s,
  );
}

/** Planche 2 — une enceinte de rappel : même son, deux distances ; on retarde la plus proche. */
function delayPlate(theme) {
  const W = 400,
    H = 150,
    S = 6.4; // 6,4 unités par mètre
  const x0 = 28,
    y = 62,
    main = x0,
    fill = x0 + 40 * S,
    ear = x0 + 52 * S;
  let s = F.grid(12.5, 12.5, 387.5, 137.5, 25);
  s +=
    F.flow(
      [
        [main + 10, y - 10],
        [ear - 8, y - 10],
      ],
      "c",
      "fc",
    ) +
    F.flow(
      [
        [fill + 10, y + 8],
        [ear - 8, y + 8],
      ],
      "s",
      "fs",
    );
  s +=
    F.speakerTop(main, y - 10, 0, 18) + F.speakerTop(fill, y + 8, 0, 14, "fs");
  const g = F.headGeometry({ cx: ear + 6, cy: y, u: 1.5 });
  s +=
    '<g transform="rotate(-90 ' +
    F.n(g.cx) +
    " " +
    F.n(g.cy) +
    ')">' +
    F.headTop(g, { shoulders: false, cross: false }) +
    "</g>";
  s +=
    F.dimension(main, y + 22, fill, y + 22, 20, "40 m") +
    F.dimension(fill, y + 22, ear + 6, y + 22, 20, "12 m");
  s +=
    F.number(1, main, y - 20, -90, 6) +
    F.number(2, fill, y - 2, -90, 14) +
    F.number(3, g.cx, y - 16, -90, 8);
  return F.figure(
    {
      width: W,
      height: H,
      theme,
      id: "o2",
      title:
        "Une enceinte principale, une enceinte de rappel 40 m plus loin, un auditeur 12 m après",
      desc: "Vue de dessus. À gauche l'enceinte principale ; 40 m à sa droite l'enceinte de rappel ; 12 m plus loin l'auditeur. Deux traits fléchés vont des enceintes à l'auditeur : celui du rappel est quatre fois plus court.",
    },
    s,
  );
}

/** Les images rendues : nom du fichier → source SVG. */
export const images = new Map();
for (const theme of ["light", "dark"]) {
  images.set("delay-distances." + theme + ".svg", delayPlate(theme));
  images.set("delay-field." + theme + ".svg", fieldPlate(theme));
}
