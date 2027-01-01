/**
 * Les courbes des pages de la console et de la régie, en SVG statique, rendues par le moteur Apache
 * ECharts du core (importé, jamais copié) : loi du fader, zones du vumètre, réponse de l'égaliseur,
 * parts d'une transition (MIX, NOIR), profil de la mire, dispositions d'une composition.
 *
 * Toutes les valeurs sont CALCULÉES par la lib (lib.mjs) : rien n'est saisi à la main, sauf ce que
 * les captures d'écran affichent (SHOWN), pour que courbe et capture disent la même chose.
 *
 * UNE base, 380 de large, texte de 14. Une courbe porte des mots : <nom>-<langue>.<thème>.svg.
 *
 * Ce module ne s'exécute pas seul : build.mjs lit sa table images.
 */
import { FONT, PALETTE, THEMES, THEME_OF, render } from "./chart.mjs";
import {
  ALIGNMENT_DBFS,
  EQ_HIGH_SHELF_HZ,
  EQ_LOW_SHELF_HZ,
  EQ_MID_Q,
  FADER_UNITY,
  LED_THEME,
  METER_FLOOR_DBFS,
  PERMITTED_MAX_DBFS,
  TRANSITIONS,
  colorBars,
  faderToDb,
  layoutCells,
  ledThreshold,
  ledZone,
  litSegments,
  shareAlong,
} from "./lib.mjs";

const BASE = { width: 380, height: 340, font: 14, title: 16 };
const LANGS = ["fr", "en"];

/**
 * Ce que les captures d'écran des pages affichent : le fader de « strip-fader » (curseur à 65 % de
 * la course) et sa crête tenue ; les réglages de la fenêtre « eq ».
 */
const SHOWN = {
  fader: 0.65,
  peakDb: -15.5,
  eq: { lowDb: -6, midDb: 4, midHz: 2000, highDb: 2 },
};

/** Un nombre à la langue de l'image, avec le vrai signe moins. */
const number = (v, lang) => {
  const s = String(Math.round(v * 10) / 10);
  return (lang === "fr" ? s.replace(".", ",") : s).replace("-", "−");
};

const title = (text, subtext, T) => ({
  text,
  subtext,
  left: 0,
  top: 0,
  itemGap: 6,
  textStyle: {
    fontSize: BASE.title,
    fontWeight: 600,
    color: T.encre,
    fontFamily: FONT,
  },
  subtextStyle: {
    color: T.muet,
    fontSize: BASE.font,
    fontFamily: FONT,
    width: BASE.width - 8,
    overflow: "break",
    lineHeight: BASE.font + 4,
  },
});

/** Une courbe : des séries nommées au bout du trait, des points numérotés. */
function lineChart(chart, lang, theme) {
  const T = THEMES[theme];
  const text = { color: T.muet, fontSize: BASE.font, fontFamily: FONT };
  const labelled = chart.series.length > 1;
  const axis = (a, horizontal) => ({
    type: a.log ? "log" : "value",
    name: a.name[lang],
    nameLocation: horizontal ? "middle" : "end",
    nameGap: horizontal ? BASE.font + 14 : 10,
    nameTextStyle: { ...text, align: horizontal ? "center" : "left" },
    min: a.min,
    max: a.max,
    ...(a.log ? {} : { interval: horizontal ? a.step * 2 : a.step }),
    axisLine: { show: true, lineStyle: { color: T.muet, width: 0.5 } },
    axisTick: {
      show: true,
      length: 3,
      lineStyle: { color: T.muet, width: 0.5 },
    },
    axisLabel: {
      ...text,
      formatter: (v) =>
        a.log && v >= 1000 ? number(v / 1000, lang) + " k" : number(v, lang),
    },
    splitLine: { lineStyle: { color: T.trait, width: 0.5 } },
  });
  const option = {
    title: title(chart.title[lang], chart.subtitle[lang], T),
    grid: {
      left: 8,
      right: labelled ? 92 : 18,
      top: BASE.title + 3 * (BASE.font + 5) + BASE.font + 22,
      bottom: BASE.font + 22,
      containLabel: true,
    },
    xAxis: axis(chart.x, true),
    yAxis: axis(chart.y, false),
    series: [
      ...chart.series.map((s, i) => ({
        type: "line",
        name: s.name[lang],
        data: s.points,
        showSymbol: false,
        z: 2,
        lineStyle: {
          width: 1.5,
          color: PALETTE[i],
          type: s.dashed ? [6, 4] : "solid",
        },
        itemStyle: { color: PALETTE[i] },
        // Un point numéroté posé au bout du trait pousse le nom plus loin.
        endLabel: {
          show: labelled,
          formatter: s.name[lang],
          color: PALETTE[i],
          fontSize: BASE.font,
          fontFamily: FONT,
          distance: chart.marked.some(
            (m) =>
              m.at[0] === s.points.at(-1)?.[0] &&
              m.at[1] === s.points.at(-1)?.[1],
          )
            ? 16
            : 6,
        },
      })),
      {
        type: "scatter",
        symbolSize: 17,
        z: 4,
        data: chart.marked.map((m) => ({
          value: m.at,
          label: { formatter: m.label },
        })),
        itemStyle: { color: T.fond, borderColor: T.encre, borderWidth: 0.75 },
        label: {
          show: true,
          position: "inside",
          color: T.encre,
          fontSize: 12,
          fontWeight: 600,
          fontFamily: FONT,
        },
      },
    ],
  };
  return render(option, {
    width: BASE.width,
    height: BASE.height,
    theme,
    title: chart.title[lang],
    desc: chart.desc[lang],
  });
}

// ── Le fader ────────────────────────────────────────────────────────────────────────────────────
const FLOOR_DB = -60;
const fader = [];
for (let i = 0; i <= 200; i++) {
  const db = faderToDb(i / 200);
  if (db >= FLOOR_DB) fader.push([i / 2, Math.round(db * 100) / 100]);
}
const shownDb = faderToDb(SHOWN.fader);

// ── Les transitions ─────────────────────────────────────────────────────────────────────────────
const shares = (kind, incoming) => {
  const table = TRANSITIONS.get(kind);
  if (table === undefined) throw new Error("transition inconnue : " + kind);
  return Array.from({ length: 101 }, (_, i) => [
    i,
    Math.round(shareAlong(table, incoming, i / 100) * 1000) / 10,
  ]);
};
const STOPS = [0, 1 / 3, 2 / 3, 1];
const stopsIn = STOPS.map(
  (p) =>
    Math.round(shareAlong(TRANSITIONS.get("mix") ?? [], true, p) * 1000) / 10,
);

// ── La mire ─────────────────────────────────────────────────────────────────────────────────────
const bars = colorBars({ width: 1920, height: 1080 });
/** La luminance d'une ligne, en % du blanc : (Y − 16) / 219, plage réduite de BT.709. */
const profile = (line) => {
  const out = [];
  const row = bars.layout[0].offset + line * bars.layout[0].stride;
  for (let x = 0; x < bars.width; x += 4)
    out.push([
      Math.round((x / bars.width) * 1000) / 10,
      Math.round((((bars.data[row + x] ?? 16) - 16) / 219) * 1000) / 10,
    ]);
  return out;
};

// ── L'égaliseur ─────────────────────────────────────────────────────────────────────────────────
/**
 * Les coefficients d'un filtre de la tranche, selon la norme Web Audio API (BiquadFilterNode,
 * « Filters Characteristics ») : plateaux à pente S = 1 (lowshelf, highshelf), cloche (peaking).
 */
function biquad(type, hz, gainDb, q, sampleRate) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * hz) / sampleRate;
  const cos = Math.cos(w0),
    sin = Math.sin(w0);
  if (type === "peaking") {
    const alpha = sin / (2 * q);
    return {
      b: [1 + alpha * A, -2 * cos, 1 - alpha * A],
      a: [1 + alpha / A, -2 * cos, 1 - alpha / A],
    };
  }
  const k = 2 * (sin / 2) * Math.SQRT2 * Math.sqrt(A); // 2 · αS · √A, avec S = 1
  if (type === "lowshelf")
    return {
      b: [
        A * (A + 1 - (A - 1) * cos + k),
        2 * A * (A - 1 - (A + 1) * cos),
        A * (A + 1 - (A - 1) * cos - k),
      ],
      a: [
        A + 1 + (A - 1) * cos + k,
        -2 * (A - 1 + (A + 1) * cos),
        A + 1 + (A - 1) * cos - k,
      ],
    };
  return {
    b: [
      A * (A + 1 + (A - 1) * cos + k),
      -2 * A * (A - 1 + (A + 1) * cos),
      A * (A + 1 + (A - 1) * cos - k),
    ],
    a: [
      A + 1 - (A - 1) * cos + k,
      2 * (A - 1 - (A + 1) * cos),
      A + 1 - (A - 1) * cos - k,
    ],
  };
}
/** Le gain d'un filtre à une fréquence, en dB : |B(e^jω)| / |A(e^jω)|. */
function gainAt({ b, a }, hz, sampleRate) {
  const w = (2 * Math.PI * hz) / sampleRate;
  const power = (c) =>
    (c[0] + c[1] * Math.cos(w) + c[2] * Math.cos(2 * w)) ** 2 +
    (c[1] * Math.sin(w) + c[2] * Math.sin(2 * w)) ** 2;
  return 10 * Math.log10(power(b) / power(a));
}
const SAMPLE_RATE = 48_000;
const EQ_FILTERS = [
  biquad("lowshelf", EQ_LOW_SHELF_HZ, SHOWN.eq.lowDb, 0, SAMPLE_RATE),
  biquad("peaking", SHOWN.eq.midHz, SHOWN.eq.midDb, EQ_MID_Q, SAMPLE_RATE),
  biquad("highshelf", EQ_HIGH_SHELF_HZ, SHOWN.eq.highDb, 0, SAMPLE_RATE),
];
/** La réponse de l'égaliseur de la capture, en dB : la somme des trois filtres. */
export const eqResponse = (hz) =>
  EQ_FILTERS.reduce((db, filter) => db + gainAt(filter, hz, SAMPLE_RATE), 0);
const eqPoints = Array.from({ length: 240 }, (_, i) => {
  const hz = 20 * Math.pow(1000, i / 239);
  return [Math.round(hz * 10) / 10, Math.round(eqResponse(hz) * 100) / 100];
});
const eqMarks = [EQ_LOW_SHELF_HZ, SHOWN.eq.midHz, EQ_HIGH_SHELF_HZ].map(
  (hz) => [hz, Math.round(eqResponse(hz) * 100) / 100],
);

// ── Le vumètre ──────────────────────────────────────────────────────────────────────────────────
const SEGMENTS = 30;
const lit = litSegments(SHOWN.peakDb, SEGMENTS);
const firstOf = (zone) =>
  Array.from({ length: SEGMENTS }, (_, i) => ledThreshold(i, SEGMENTS)).find(
    (t) => ledZone(t) === zone,
  ) ?? 0;
const METER_TEXT = {
  title: {
    fr: "Le vumètre, segment par segment",
    en: "The meter, segment by segment",
  },
  subtitle: {
    fr: "30 segments de 2 dB. Pleins : ceux que la capture allume. −18 : l'alignement. −9 : le maximum permis.",
    en: "30 segments, 2 dB each. Filled: lit in the screenshot. −18: alignment. −9: permitted maximum.",
  },
  axis: { fr: "niveau de crête (dBFS)", en: "peak level (dBFS)" },
  shown: { fr: "capture", en: "screenshot" },
};

function renderMeter(lang, theme) {
  const T = THEMES[theme];
  const text = { color: T.muet, fontSize: BASE.font, fontFamily: FONT };
  const line = (at, label, dashed, distance) => ({
    xAxis: at,
    lineStyle: { color: T.encre, width: 0.75, type: dashed ? [4, 3] : "solid" },
    label: {
      formatter: label,
      position: "end",
      color: T.encre,
      fontSize: BASE.font,
      fontFamily: FONT,
      distance,
    },
  });
  const option = {
    title: title(METER_TEXT.title[lang], METER_TEXT.subtitle[lang], T),
    grid: {
      left: 10,
      right: 16,
      top: BASE.title + 3 * (BASE.font + 5) + BASE.font * 4 + 20,
      bottom: BASE.font + 22,
      containLabel: true,
    },
    xAxis: {
      type: "value",
      min: METER_FLOOR_DBFS,
      max: 0,
      interval: 12,
      name: METER_TEXT.axis[lang],
      nameLocation: "middle",
      nameGap: BASE.font + 14,
      nameTextStyle: text,
      axisLine: { show: true, lineStyle: { color: T.muet, width: 0.5 } },
      axisTick: {
        show: true,
        length: 3,
        lineStyle: { color: T.muet, width: 0.5 },
      },
      axisLabel: { ...text, formatter: (v) => number(v, lang) },
      splitLine: { show: false },
    },
    yAxis: { type: "value", min: 0, max: 1, show: false },
    series: [
      {
        type: "custom",
        z: 2,
        data: Array.from({ length: SEGMENTS }, (_, i) => [
          ledThreshold(i, SEGMENTS),
          i,
        ]),
        renderItem: (_params, api) => {
          const threshold = api.value(0);
          const on = api.value(1) < lit;
          const a = api.coord([threshold - 2, 1]);
          const b = api.coord([threshold, 0]);
          return {
            type: "rect",
            shape: {
              x: a[0] + 1,
              y: a[1],
              width: Math.max(1, b[0] - a[0] - 2),
              height: b[1] - a[1],
            },
            style: {
              fill: on ? LED_THEME[ledZone(threshold)] : "none",
              stroke: on ? T.encre : T.muet,
              lineWidth: 0.5,
            },
          };
        },
        markLine: {
          symbol: "none",
          silent: true,
          data: [
            line(ALIGNMENT_DBFS, number(ALIGNMENT_DBFS, lang), false, 4),
            line(
              PERMITTED_MAX_DBFS,
              number(PERMITTED_MAX_DBFS, lang),
              false,
              4,
            ),
            line(
              SHOWN.peakDb,
              METER_TEXT.shown[lang] +
                (lang === "fr" ? " : " : ": ") +
                number(SHOWN.peakDb, lang),
              true,
              BASE.font + 10,
            ),
          ],
        },
      },
    ],
  };
  const desc = {
    fr:
      "Trente segments de 2 dB, de " +
      number(METER_FLOOR_DBFS, "fr") +
      " à 0 dBFS : verts jusqu'à " +
      number(ALIGNMENT_DBFS, "fr") +
      ", orange à partir de " +
      number(firstOf("warn"), "fr") +
      ", rouges à partir de " +
      number(firstOf("bad"), "fr") +
      ". La capture, crête à " +
      number(SHOWN.peakDb, "fr") +
      " dBFS, en allume " +
      String(lit) +
      ".",
    en:
      "Thirty 2 dB segments from " +
      number(METER_FLOOR_DBFS, "en") +
      " to 0 dBFS: green up to " +
      number(ALIGNMENT_DBFS, "en") +
      ", amber from " +
      number(firstOf("warn"), "en") +
      ", red from " +
      number(firstOf("bad"), "en") +
      ". The screenshot, peaking at " +
      number(SHOWN.peakDb, "en") +
      " dBFS, lights " +
      String(lit) +
      " of them.",
  };
  return render(option, {
    width: BASE.width,
    height: 250,
    theme,
    title: METER_TEXT.title[lang],
    desc: desc[lang],
  });
}

// ── Les dispositions d'une composition : les cases que la lib calcule, deux par rangée ────────────
const LAYOUTS = [
  ["side", 2],
  ["grid", 4],
  ["main", 3],
  ["corner", 2],
];
function renderLayouts(theme) {
  const T = THEMES[theme];
  const panel = { w: 168, h: 94.5, gapX: 18, gapY: 44, left: 13, top: 12 };
  const elements = [];
  LAYOUTS.forEach(([kind, cells], k) => {
    const x0 = panel.left + (k % 2) * (panel.w + panel.gapX);
    const y0 = panel.top + Math.floor(k / 2) * (panel.h + panel.gapY);
    elements.push({
      type: "rect",
      shape: { x: x0, y: y0, width: panel.w, height: panel.h },
      style: { fill: "none", stroke: T.muet, lineWidth: 0.5 },
    });
    layoutCells(kind, cells).forEach((cell, i) => {
      const box = {
        x: x0 + cell.x * panel.w,
        y: y0 + cell.y * panel.h,
        width: cell.w * panel.w,
        height: cell.h * panel.h,
      };
      const color = PALETTE[i % PALETTE.length];
      elements.push({
        type: "rect",
        shape: box,
        style: { fill: color, opacity: 0.22, stroke: "none" },
        z: 2 + i,
      });
      elements.push({
        type: "rect",
        shape: box,
        style: { fill: "none", stroke: color, lineWidth: 1 },
        z: 2 + i,
      });
      elements.push({
        type: "text",
        style: {
          text: String(i + 1),
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
          textAlign: "center",
          textVerticalAlign: "middle",
          fill: T.encre,
          fontSize: BASE.font,
          fontWeight: 600,
          fontFamily: FONT,
        },
        z: 10,
      });
    });
    elements.push({
      type: "text",
      style: {
        text: '"' + kind + '"',
        x: x0 + panel.w / 2,
        y: y0 + panel.h + 20,
        textAlign: "center",
        textVerticalAlign: "middle",
        fill: T.encre,
        fontSize: BASE.font,
        fontFamily: FONT,
      },
    });
  });
  return render(
    { graphic: { elements } },
    {
      width: BASE.width,
      height: 2 * panel.h + panel.gapY + 52,
      theme,
      title: "side, grid, main, corner",
      desc: "Quatre cadres 16:9 : deux images côte à côte ; quatre en grille 2 × 2 ; une grande à gauche et deux petites en colonne ; une image plein cadre et une petite dans le coin en bas à droite.",
    },
  );
}

const travel = {
  name: { fr: "course du levier (%)", en: "lever travel (%)" },
  min: 0,
  max: 100,
  step: 10,
};
const share = {
  name: { fr: "part de l'image (%)", en: "share of the picture (%)" },
  min: 0,
  max: 100,
  step: 25,
};
const CHARTS = [
  {
    name: "eq-response",
    title: {
      fr: "Ce que l'égaliseur fait au son",
      en: "What the equaliser does to the sound",
    },
    subtitle: {
      fr: "Gain selon la fréquence, pour les réglages de la capture. 1 : grave. 2 : médium. 3 : aigu.",
      en: "Gain against frequency, for the settings in the screenshot. 1: low. 2: mid. 3: high.",
    },
    desc: {
      fr:
        "Réponse de l'égaliseur : " +
        number(SHOWN.eq.lowDb, "fr") +
        " dB dans le grave, une bosse de " +
        number(SHOWN.eq.midDb, "fr") +
        " dB autour de 2 kHz, " +
        number(SHOWN.eq.highDb, "fr") +
        " dB dans l'aigu.",
      en:
        "Equaliser response: " +
        number(SHOWN.eq.lowDb, "en") +
        " dB in the lows, a " +
        number(SHOWN.eq.midDb, "en") +
        " dB bump around 2 kHz, " +
        number(SHOWN.eq.highDb, "en") +
        " dB in the highs.",
    },
    x: {
      name: { fr: "fréquence (Hz)", en: "frequency (Hz)" },
      min: 20,
      max: 20_000,
      step: 0,
      log: true,
    },
    y: {
      name: { fr: "gain (dB)", en: "gain (dB)" },
      min: -12,
      max: 12,
      step: 6,
    },
    series: [{ name: { fr: "réponse", en: "response" }, points: eqPoints }],
    marked: eqMarks.map((at, i) => ({ at, label: String(i + 1) })),
  },
  {
    name: "fader-law",
    title: { fr: "La loi du fader", en: "The fader law" },
    subtitle: {
      fr: "Ce que le fader donne, en dB, selon sa position. 1 : le repère 0 dB. 2 : le fader de la capture.",
      en: "What the fader gives, in dB, along its travel. 1: the 0 dB mark. 2: the fader in the screenshot.",
    },
    desc: {
      fr:
        "Courbe de la position du fader vers son gain : 0 dB à " +
        number(FADER_UNITY * 100, "fr") +
        " % de la course, +10 dB en haut ; le fader de la capture, à 65 %, donne " +
        number(shownDb, "fr") +
        " dB.",
      en:
        "Fader position to gain: 0 dB at " +
        number(FADER_UNITY * 100, "en") +
        "% of the travel, +10 dB at the top; the fader in the screenshot, at 65%, gives " +
        number(shownDb, "en") +
        " dB.",
    },
    x: {
      name: { fr: "position du fader (%)", en: "fader position (%)" },
      min: 0,
      max: 100,
      step: 10,
    },
    y: {
      name: { fr: "gain (dB)", en: "gain (dB)" },
      min: FLOOR_DB,
      max: 10,
      step: 10,
    },
    series: [{ name: { fr: "fader", en: "fader" }, points: fader }],
    marked: [
      { at: [FADER_UNITY * 100, 0], label: "1" },
      { at: [SHOWN.fader * 100, Math.round(shownDb * 10) / 10], label: "2" },
    ],
  },
  {
    name: "tbar-shares",
    title: {
      fr: "MIX : la part de chaque image",
      en: "MIX: how much of each picture",
    },
    subtitle: {
      fr: "Selon la course du levier. Les numéros 1 à 4 sont ceux des quatre captures.",
      en: "Along the lever travel. Numbers 1 to 4 match the four screenshots.",
    },
    desc: {
      fr:
        "Deux droites qui se croisent à mi-course : l'image à l'antenne passe de 100 % à 0, l'image prête de 0 à 100 %. Aux quatre captures, l'image prête vaut " +
        stopsIn.map((v) => number(v, "fr") + " %").join(", ") +
        ".",
      en:
        "Two straight lines crossing at mid-travel: the picture on air goes from 100% to 0, the previewed one from 0 to 100%. At the four screenshots the previewed picture is at " +
        stopsIn.map((v) => number(v, "en") + "%").join(", ") +
        ".",
    },
    x: travel,
    y: share,
    series: [
      {
        name: { fr: "sortante", en: "outgoing" },
        points: shares("mix", false),
      },
      {
        name: { fr: "entrante", en: "incoming" },
        points: shares("mix", true),
        dashed: true,
      },
    ],
    marked: STOPS.map((p, i) => ({
      at: [Math.round(p * 1000) / 10, stopsIn[i] ?? 0],
      label: String(i + 1),
    })),
  },
  {
    name: "dip-shares",
    title: { fr: "NOIR : on passe par le noir", en: "DIP: through black" },
    subtitle: {
      fr: "L'image sortante s'éteint, puis l'entrante monte. À mi-course : rien que du noir.",
      en: "The outgoing picture fades out, then the incoming one fades in. At mid-travel: black only.",
    },
    desc: {
      fr: "L'image à l'antenne descend de 100 % à 0 sur la première moitié de la course ; l'image prête monte de 0 à 100 % sur la seconde.",
      en: "The picture on air falls from 100% to 0 over the first half of the travel; the previewed one rises from 0 to 100% over the second half.",
    },
    x: travel,
    y: share,
    series: [
      {
        name: { fr: "sortante", en: "outgoing" },
        points: shares("dip", false),
      },
      {
        name: { fr: "entrante", en: "incoming" },
        points: shares("dip", true),
        dashed: true,
      },
    ],
    marked: [{ at: [50, 0], label: "2" }],
  },
  {
    name: "bars-profile",
    title: {
      fr: "La mire, le long de deux lignes",
      en: "The test pattern along two lines",
    },
    subtitle: {
      fr: "Luminance en % du blanc. Trait plein : à travers les barres. Tirets : à travers la rangée du bas.",
      en: "Luma in % of white. Solid: across the bars. Dashed: across the bottom row.",
    },
    desc: {
      fr: "À travers les barres, la luminance descend en escalier du blanc 75 % au bleu. À travers la rangée du bas : gris 15 %, noir, blanc 100 %, noir, puis les petites marches du PLUGE autour du noir.",
      en: "Across the bars, luma steps down from 75% white to blue. Across the bottom row: 15% grey, black, 100% white, black, then the small PLUGE steps around black.",
    },
    x: {
      name: {
        fr: "position dans la ligne (%)",
        en: "position along the line (%)",
      },
      min: 0,
      max: 100,
      step: 12.5,
    },
    y: {
      name: { fr: "luminance (%)", en: "luma (%)" },
      min: -10,
      max: 110,
      step: 20,
    },
    series: [
      {
        name: { fr: "barres", en: "bars" },
        points: profile(Math.round(bars.height * 0.3)),
      },
      {
        name: { fr: "bas", en: "bottom" },
        points: profile(Math.round(bars.height * 0.9)),
        dashed: true,
      },
    ],
    marked: [],
  },
];

/** Les images rendues : nom du fichier → source SVG. */
export const images = new Map();
for (const [file, theme] of Object.entries(THEME_OF)) {
  for (const lang of LANGS) {
    for (const chart of CHARTS)
      images.set(
        chart.name + "-" + lang + "." + file + ".svg",
        lineChart(chart, lang, theme),
      );
    images.set(
      "meter-zones-" + lang + "." + file + ".svg",
      renderMeter(lang, theme),
    );
  }
  images.set("compose-layouts." + file + ".svg", renderLayouts(theme));
}
