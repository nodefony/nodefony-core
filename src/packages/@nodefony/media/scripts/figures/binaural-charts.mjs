#!/usr/bin/env node
/**
 * Les courbes de la documentation du binaural, en SVG statique, rendues par le moteur Apache ECharts
 * du core (importé, jamais copié) : sans police ni ressource externe, sans script.
 *
 * UNE base, 380 de large, texte de 14 : affichée à 343 px sur un téléphone, le texte y fait 12,6 px.
 * Une courbe porte des mots : un fichier par langue, <nom>-<langue>.<thème>.svg.
 *
 * Les données viennent de binaural-data.json, calculé depuis le décodeur de la lib par
 * binaural-data.mjs. Rien n'est inventé ici.
 *
 * Ce module ne s'exécute pas seul : build.mjs lit sa table images.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FONT, THEMES, THEME_OF, formatNumber, render } from "./chart.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
import { TONES, spectrum, waveform } from "./figures.mjs";

const data = JSON.parse(
  await readFile(path.join(here, "binaural-data.json"), "utf8"),
);

/** Les deux bases : largeur, hauteur, taille du texte, une étiquette d'abscisse sur combien. */
const BASES = {
  "": { width: 380, height: 350, font: 14, title: 16, sparse: 2 },
};

/** Les images rendues : nom du fichier → source SVG. */
export const images = new Map();
const DASHES = ["solid", [7, 4], [2, 4]];
const SYMBOLS = ["circle", "triangle", "rect"];

/** Entier à la française, avec le vrai signe moins. */
const integer = (v) => formatNumber(v).replace(/^[-‐]/, "−");
const hz = (f) =>
  f < 1000
    ? f + " Hz"
    : String(Math.round(f / 100) / 10).replace(".", ",") + " kHz";

// Azimuts en étiquettes (« −90° ») : l'axe s'arrête ainsi à ±180°.
const azimuths = data.itd.map((_, i) =>
  (-180 + i * data.step + "°").replace("-", "−"),
);
// Zéro des spectres : le niveau moyen de 250 Hz à 1 kHz, source devant (comme dans le dessin 2).
const zero = data.front.slice(0, 7).reduce((a, b) => a + b, 0) / 7;
const relative = (values) =>
  values.map((v) => Math.round((v - zero) * 10) / 10);

/**
 * Une courbe, pour une base et un thème.
 * chart : { title, subtitle (lignes), categories, every (une étiquette sur combien, base large),
 *           axes: [{ name, min, max, step }], series: [{ name, values, axis }], markers, desc }
 */
function lineChart(chart, base, theme) {
  const T = THEMES[theme];
  const text = { color: T.muet, fontSize: base.font, fontFamily: FONT };
  const subtitle =
    base.sparse > 1 ? chart.subtitle.join("\n") : chart.subtitle.join(" ");
  const lines = base.sparse > 1 ? chart.subtitle.length : 1;
  const top = base.title + 10 + lines * (base.font + 5) + base.font + 22;
  const bottom = base.font + 16;
  const every = chart.every * base.sparse;
  const axis = (a, i) => ({
    type: "value",
    name: a.name,
    position: i ? "right" : "left",
    nameLocation: "end",
    nameGap: 10,
    nameTextStyle: {
      ...text,
      align: i ? "right" : "left",
      verticalAlign: "bottom",
    },
    min: a.min,
    max: a.max,
    interval: a.step * base.sparse,
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { ...text, formatter: integer },
    splitLine: { show: i === 0, lineStyle: { color: T.trait, type: "dashed" } },
  });
  return render(
    {
      title: {
        text: chart.title,
        subtext: subtitle,
        left: 0,
        top: 0,
        itemGap: 6,
        textStyle: {
          fontSize: base.title,
          fontWeight: 600,
          color: T.encre,
          fontFamily: FONT,
        },
        subtextStyle: { ...text, lineHeight: base.font + 5 },
      },
      legend: {
        data: chart.series.map((s) => s.name),
        bottom: 0,
        itemWidth: 30,
        itemHeight: 9,
        itemGap: 14,
        textStyle: text,
      },
      grid: {
        left: 6,
        right: 6,
        top,
        bottom: bottom + 8,
        outerBounds: { left: 0, right: 0, top: 0, bottom },
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: chart.categories,
        axisLine: { lineStyle: { color: T.neutre } },
        axisTick: {
          show: true,
          alignWithLabel: true,
          interval: (i) => i % every === 0,
          lineStyle: { color: T.neutre },
        },
        axisLabel: {
          ...text,
          interval: (i) => i % every === 0,
          hideOverlap: false,
        },
        splitLine: { show: false },
      },
      yAxis: chart.axes.map(axis),
      series: chart.series.map((s, i) => ({
        name: s.name,
        type: "line",
        yAxisIndex: s.axis ?? 0,
        data: s.values,
        smooth: false,
        showSymbol: Boolean(chart.markers),
        symbol: SYMBOLS[i],
        symbolSize: 7,
        lineStyle: { width: 2.5, type: DASHES[i] },
        emphasis: { disabled: true },
      })),
    },
    {
      width: base.width,
      height: base.height,
      theme,
      title: chart.title,
      desc: chart.desc,
    },
  );
}

/** Les mots des deux courbes, par langue. */
const CHART_WORDS = {
  fr: {
    ears: {
      title: "Retard et niveau entre les oreilles",
      subtitle: [
        "droite moins gauche, selon l'azimut",
        "de la source (0° devant, positif à droite)",
      ],
      delay: "retard (µs)",
      level: "niveau (dB)",
      desc: "Retard et écart de niveau entre les oreilles, de −180° à +180° : nuls devant et derrière, extrêmes sur les côtés (776 µs à ±90°, 16,2 dB vers ±60°).",
    },
    pinna: {
      title: "Ce que reçoit l'oreille selon la direction",
      subtitle: [
        "oreille droite, par tiers d'octave ; zéro : niveau",
        "moyen de 250 Hz à 1 kHz, source devant",
      ],
      level: "niveau (dB)",
      front: "devant",
      up: "au-dessus",
      back: "derrière",
      desc: "Niveau reçu par l'oreille droite de 250 Hz à 16 kHz pour une source devant, au-dessus et derrière : les trois courbes se séparent au-dessus de 1 kHz.",
    },
  },
  en: {
    ears: {
      title: "Delay and level between the ears",
      subtitle: [
        "right minus left, by source azimuth",
        "(0° in front, positive to the right)",
      ],
      delay: "delay (µs)",
      level: "level (dB)",
      desc: "Delay and level difference between the ears, from −180° to +180°: zero in front and behind, largest on the sides (776 µs at ±90°, 16.2 dB near ±60°).",
    },
    pinna: {
      title: "What the ear receives, by direction",
      subtitle: [
        "right ear, in third octaves; zero: mean level",
        "from 250 Hz to 1 kHz, source in front",
      ],
      level: "level (dB)",
      front: "in front",
      up: "above",
      back: "behind",
      desc: "Level received by the right ear from 250 Hz to 16 kHz for a source in front, above and behind: the three curves part above 1 kHz.",
    },
  },
};
const charts = (lang) => {
  const W = CHART_WORDS[lang];
  return {
    "binaural-ear-cues": {
      title: W.ears.title,
      subtitle: W.ears.subtitle,
      categories: azimuths,
      every: 9,
      axes: [
        { name: W.ears.delay, min: -800, max: 800, step: 200 },
        { name: W.ears.level, min: -20, max: 20, step: 5 },
      ],
      series: [
        { name: W.ears.delay, values: data.itd },
        { name: W.ears.level, values: data.ild, axis: 1 },
      ],
      desc: W.ears.desc,
    },
    "binaural-pinna-response": {
      title: W.pinna.title,
      subtitle: W.pinna.subtitle,
      categories: data.fc.map((f) =>
        lang === "fr" ? hz(f) : hz(f).replace(",", "."),
      ),
      every: 3,
      axes: [{ name: W.pinna.level, min: -20, max: 10, step: 5 }],
      series: [
        { name: W.pinna.front, values: relative(data.front) },
        { name: W.pinna.up, values: relative(data.up) },
        { name: W.pinna.back, values: relative(data.back) },
      ],
      markers: true,
      desc: W.pinna.desc,
    },
  };
};

// Toute image qui porte des mots sort par langue : images/<nom>[-etroit]-<langue>.<thème>.svg.
for (const lang of Object.keys(CHART_WORDS))
  for (const [name, chart] of Object.entries(charts(lang)))
    for (const [suffix, base] of Object.entries(BASES))
      for (const [ext, theme] of Object.entries(THEME_OF)) {
        const svg = lineChart(chart, base, theme);
        images.set(name + suffix + "-" + lang + "." + ext + ".svg", svg);
      }

/* ───────────── Graphiques du métier : polaire et réponses impulsionnelles ─────────────
 * Ils portent des mots : un fichier par langue, images/<nom>[-etroit]-<langue>.<thème>.svg.
 * Les deux oreilles y gardent les tons des planches (doc-figures.mjs) : droite bleu plein, gauche
 * vert d'eau en tirets. */
const WORDS = {
  fr: {
    right: "oreille droite (D)",
    left: "oreille gauche (G)",
    R: "D",
    L: "G",
    level: "niveau reçu (dB), zéro : source devant",
    map: "Niveau reçu par l'oreille droite selon la fréquence et l'azimut de la source",
    whole: "réponse entière",
    low: "sous 1,5 kHz",
    ms: "ms",
    decimal: ",",
  },
  en: {
    right: "right ear (R)",
    left: "left ear (L)",
    R: "R",
    L: "L",
    level: "level received (dB), zero: source in front",
    map: "Level received by the right ear, by frequency and source azimuth",
    whole: "whole response",
    low: "below 1.5 kHz",
    ms: "ms",
    decimal: ".",
  },
};
const TONE_OF = { [THEME_OF.light]: TONES.light, [THEME_OF.dark]: TONES.dark };
const number = (v, digits, lang) =>
  v.toFixed(digits).replace(".", WORDS[lang].decimal).replace("-", "−");

/** Polaire : le niveau reçu par chaque oreille selon l'azimut ; 0° en haut, positif à droite, tous les 30°. mark : azimut à repérer. */
function polar(base, theme, lang, mark) {
  const T = THEMES[theme],
    C = TONE_OF[theme],
    W = WORDS[lang];
  const text = { color: T.muet, fontSize: base.font, fontFamily: FONT };
  const angle = (i) => (((-180 + i * data.step) % 360) + 360) % 360;
  const closed = (values) =>
    values
      .map((v, i) => [v, angle(i)])
      .toSorted((a, b) => a[1] - b[1])
      .concat([[values[36], 360]]);
  const narrow = base.sparse > 1;
  const size = base.height;
  return render(
    {
      legend: {
        data: [W.right, W.left],
        bottom: 0,
        itemWidth: 30,
        itemHeight: 9,
        itemGap: 14,
        textStyle: text,
      },
      title: {
        text: W.level,
        left: "center",
        top: 0,
        textStyle: { ...text, fontWeight: 400 },
      },
      polar: {
        center: ["50%", (size - 8) / 2 + base.font + 12],
        radius: (narrow ? base.width : size) / 2 - (narrow ? 48 : 58),
      },
      angleAxis: {
        type: "value",
        min: 0,
        max: 360,
        interval: 30,
        startAngle: 90,
        clockwise: true,
        axisLine: { lineStyle: { color: T.neutre, width: 0.75 } },
        axisTick: {
          show: true,
          length: 4,
          lineStyle: { color: T.neutre, width: 0.5 },
        },
        minorTick: {
          show: true,
          splitNumber: 6,
          length: 2,
          lineStyle: { color: T.neutre, width: 0.5 },
        },
        splitLine: { lineStyle: { color: T.trait, width: 0.5 } },
        axisLabel: {
          ...text,
          formatter: (v) =>
            (v === 360 ? "" : (v > 180 ? v - 360 : v) + "°").replace("-", "−"),
        },
      },
      radiusAxis: {
        min: -20,
        max: 5,
        interval: 5,
        axisLine: { show: false },
        axisTick: { show: false },
        // Le zéro n'est pas écrit : les deux courbes y passent à 0° (c'est la définition du zéro, dite dans le titre).
        axisLabel: {
          ...text,
          formatter: (v) =>
            v % 10 === 0 && v !== 0 ? String(v).replace("-", "−") : "",
          margin: 4,
        },
        splitLine: { lineStyle: { color: T.trait, width: 0.5 } },
      },
      series: [
        {
          name: W.right,
          type: "line",
          coordinateSystem: "polar",
          data: closed(data.levelRight),
          showSymbol: false,
          symbol: "none",
          lineStyle: { width: 1.5, color: C.sound },
          itemStyle: { color: C.sound },
          markPoint:
            mark === undefined
              ? undefined
              : {
                  symbol: "circle",
                  symbolSize: 7,
                  data: [
                    {
                      coord: [data.levelRight[(mark + 180) / data.step], mark],
                    },
                  ],
                  label: {
                    show: true,
                    position: "left",
                    distance: 6,
                    formatter: () =>
                      number(
                        data.levelRight[(mark + 180) / data.step],
                        1,
                        lang,
                      ) + " dB",
                    ...text,
                    color: C.sound,
                    fontWeight: 600,
                    textBorderColor: C.paper,
                    textBorderWidth: 3,
                  },
                },
        },
        {
          name: W.left,
          type: "line",
          coordinateSystem: "polar",
          data: closed(data.levelLeft),
          showSymbol: false,
          symbol: "none",
          lineStyle: { width: 1.5, type: [6, 3], color: C.left },
          itemStyle: { color: C.left },
          markPoint:
            mark === undefined
              ? undefined
              : {
                  symbol: "diamond",
                  symbolSize: 8,
                  data: [
                    { coord: [data.levelLeft[(mark + 180) / data.step], mark] },
                  ],
                  label: {
                    show: true,
                    position: "left",
                    distance: 5,
                    formatter: () =>
                      number(
                        data.levelLeft[(mark + 180) / data.step],
                        1,
                        lang,
                      ) + " dB",
                    ...text,
                    color: C.left,
                    fontWeight: 600,
                    textBorderColor: C.paper,
                    textBorderWidth: 3,
                  },
                },
        },
      ],
    },
    {
      width: base.width,
      height: size + 2 * base.font + 22,
      theme,
      title: W.level,
      desc: W.right + ", " + W.left,
    },
  );
}

/**
 * Les VRAIES réponses impulsionnelles du décodeur pour un azimut : en haut la réponse entière de chaque
 * oreille (l'écart de niveau s'y voit), en bas sa part grave, sous 1,5 kHz, là où se lit le retard — coté
 * entre les deux crêtes. La courbe est la réponse continue entre les échantillons (bande limitée).
 */
function impulses(base, theme, lang, azimuth) {
  const T = THEMES[theme],
    C = TONE_OF[theme],
    W = WORDS[lang];
  const text = { color: T.muet, fontSize: base.font, fontFamily: FONT };
  const t0 = 0.5,
    t1 = 4,
    dt = 0.01;
  const trace = (samples, lowPassHz) => {
    const sp = spectrum(samples);
    const out = [];
    for (let t = t0; t <= t1 + 1e-9; t += dt)
      out.push([
        Math.round(t * 1000) / 1000,
        waveform(sp, (t * data.rate) / 1000, { lowPassHz, rate: data.rate }),
      ]);
    return out;
  };
  const ir = data.ir[azimuth];
  const whole = { R: trace(ir.right, 0), L: trace(ir.left, 0) },
    low = { R: trace(ir.right, 1500), L: trace(ir.left, 1500) };
  const crest = (points) =>
    points.reduce((a, b) => (Math.abs(b[1]) > Math.abs(a[1]) ? b : a));
  const tR = crest(low.R)[0],
    tL = crest(low.L)[0];
  const bound = (sets) => {
    const m = Math.max(...sets.flatMap((s) => s.map((p) => Math.abs(p[1]))));
    const step = m > 0.5 ? 0.5 : m > 0.05 ? 0.05 : 0.01;
    return Math.ceil(m / step) * step;
  };
  const bWhole = bound([whole.R, whole.L]),
    bLow = bound([low.R, low.L]);
  const narrow = base.sparse > 1;
  const h = narrow ? 150 : 140,
    top = base.font + 14,
    gap = base.font + 26,
    left = narrow ? 50 : 54,
    right = 26;
  const x = (gridIndex, labels) => ({
    gridIndex,
    type: "value",
    min: t0,
    max: t1,
    interval: 0.5,
    axisLine: { lineStyle: { color: T.neutre, width: 0.5 } },
    axisTick: { length: 3, lineStyle: { color: T.neutre, width: 0.5 } },
    splitLine: { lineStyle: { color: T.trait, width: 0.5 } },
    axisLabel: {
      ...text,
      show: labels,
      formatter: (v) => (Number.isInteger(v) ? v + " " + W.ms : ""),
    },
  });
  const y = (gridIndex, name, b) => ({
    gridIndex,
    type: "value",
    min: -b,
    max: b,
    interval: b,
    name,
    nameLocation: "end",
    nameGap: 8,
    nameTextStyle: { ...text, align: "left", padding: [0, 0, 0, -left + 4] },
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { lineStyle: { color: T.trait, width: 0.5 } },
    axisLabel: {
      ...text,
      formatter: (v) =>
        v === 0
          ? "0"
          : number(
              v,
              b < 0.1 ? 2 : b < 1 ? (Number.isInteger(b * 10) ? 1 : 2) : 0,
              lang,
            ),
    },
  });
  const line = (points, axisIndex, color, dashed, letter, shift) => ({
    type: "line",
    xAxisIndex: axisIndex,
    yAxisIndex: axisIndex,
    data: points,
    showSymbol: false,
    smooth: false,
    lineStyle: { width: 1.5, color, type: dashed ? [6, 3] : "solid" },
    itemStyle: { color },
    endLabel: {
      show: true,
      formatter: () => letter,
      ...text,
      color,
      fontWeight: 600,
      distance: 5,
      offset: [0, shift],
    },
    emphasis: { disabled: true },
    silent: true,
  });
  const cote = number(Math.abs(tL - tR), 2, lang) + " " + W.ms;
  const series = [
    line(whole.R, 0, C.sound, false, W.R, -9),
    line(whole.L, 0, C.left, true, W.L, 9),
    line(low.R, 1, C.sound, false, W.R, -9),
    line(low.L, 1, C.left, true, W.L, 9),
  ];
  series[2].markLine = {
    symbol: "none",
    silent: true,
    label: { show: false },
    lineStyle: { color: T.muet, width: 0.75, type: [3, 2.5] },
    data: [{ xAxis: tR }, { xAxis: tL }],
  };
  series[2].markArea = {
    silent: true,
    itemStyle: { color: C.sound, opacity: 0.1 },
    label: {
      show: true,
      position: "insideTop",
      formatter: () => cote,
      ...text,
      color: T.encre,
      fontWeight: 600,
      textBorderColor: C.paper,
      textBorderWidth: 3,
    },
    data: [[{ xAxis: Math.min(tR, tL) }, { xAxis: Math.max(tR, tL) }]],
  };
  return render(
    {
      grid: [
        { left, right, top, height: h },
        { left, right, top: top + h + gap, height: h },
      ],
      xAxis: [x(0, false), x(1, true)],
      yAxis: [y(0, W.whole, bWhole), y(1, W.low, bLow)],
      series,
    },
    {
      width: base.width,
      height: top + 2 * h + gap + base.font + 16,
      theme,
      title: W.whole + " ; " + W.low,
      desc: cote,
    },
  );
}

/**
 * Carte de chaleur fréquence × direction : ce que reçoit l'oreille droite pour chaque azimut (en abscisse)
 * et chaque tiers d'octave (en ordonnée). Échelle à luminance croissante (du sombre au clair), lisible en
 * gris et par un daltonien : le clair est fort, le sombre est faible.
 */
function heat(base, theme, lang) {
  const T = THEMES[theme],
    W = WORDS[lang];
  const text = { color: T.muet, fontSize: base.font, fontFamily: FONT };
  const narrow = base.sparse > 1;
  const cells = [];
  // Un azimut sur deux (tous les 10°) : la carte reste sous 150 Ko.
  const columns = data.map.filter((_, i) => i % 2 === 0),
    labels = azimuths.filter((_, i) => i % 2 === 0);
  columns.forEach((row, x) => row.forEach((v, y) => cells.push([x, y, v])));
  const everyX = narrow ? 9 : 3,
    everyY = narrow ? 6 : 3;
  return render(
    {
      grid: {
        left: narrow ? 62 : 66,
        right: 10,
        top: 8,
        bottom: 2 * base.font + 46,
      },
      xAxis: {
        type: "category",
        data: labels,
        axisLine: { show: false },
        axisTick: {
          show: true,
          alignWithLabel: true,
          interval: (i) => i % everyX === 0,
          lineStyle: { color: T.neutre, width: 0.5 },
        },
        axisLabel: { ...text, interval: (i) => i % everyX === 0 },
        splitLine: { show: false },
      },
      yAxis: {
        type: "category",
        data: data.fc.map((f) =>
          lang === "fr" ? hz(f) : hz(f).replace(",", "."),
        ),
        axisLine: { show: false },
        axisTick: {
          show: true,
          alignWithLabel: true,
          interval: (i) => i % everyY === 0,
          lineStyle: { color: T.neutre, width: 0.5 },
        },
        axisLabel: { ...text, interval: (i) => i % everyY === 0 },
        splitLine: { show: false },
      },
      visualMap: {
        type: "continuous",
        min: -25,
        max: 10,
        calculable: false,
        orient: "horizontal",
        left: "center",
        bottom: 0,
        itemWidth: 10,
        itemHeight: narrow ? 170 : 240,
        text: ["+10 dB", "−25 dB"],
        textStyle: text,
        inRange: {
          color: [
            "#440154",
            "#414487",
            "#2a788e",
            "#22a884",
            "#7ad151",
            "#fde725",
          ],
        },
      },
      series: [
        {
          type: "heatmap",
          data: cells,
          progressive: 0,
          emphasis: { disabled: true },
          itemStyle: { borderWidth: 0 },
        },
      ],
    },
    {
      width: base.width,
      height: narrow ? 330 : 360,
      theme,
      title: W.map,
      desc: W.map,
    },
  );
}

const TRADE = {
  "binaural-map": (base, theme, lang) => heat(base, theme, lang),
  "binaural-polar": (base, theme, lang) =>
    polar({ ...base, height: base.sparse > 1 ? 330 : 400 }, theme, lang, 60),
  "binaural-impulse-90": (base, theme, lang) => impulses(base, theme, lang, 90),
  "binaural-impulse-0": (base, theme, lang) => impulses(base, theme, lang, 0),
};
/** La carte ne sort qu'en base étroite : en base large elle dépasse 150 Ko pour la même information. */
for (const [name, draw] of Object.entries(TRADE))
  for (const lang of Object.keys(WORDS))
    for (const [suffix, base] of Object.entries(BASES))
      for (const [ext, theme] of Object.entries(THEME_OF)) {
        const svg = draw(base, theme, lang);
        images.set(name + suffix + "-" + lang + "." + ext + ".svg", svg);
      }
