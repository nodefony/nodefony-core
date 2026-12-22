/**
 * L'image du terminal de développement (`service/dev/devFrame.ts`) : trois
 * zones, repli en colonnes, fenêtre ancrée sur un `seq`, dessin différentiel.
 */
import { describe, it, expect } from "vitest";
import { brandMark } from "../cli/brand";
import { visibleWidth } from "../runtime/textWidth";
import {
  FrameHeights,
  frameJournalRows,
  diffFrame,
  diffFrameScrolled,
  renderFrame,
  scrollAnchor,
  StatusBarCache,
  topAnchor,
  type IFrameModel,
  type IFrameStatus,
} from "../service/dev/devFrame";
import { helpBand } from "../service/dev/devBand";
import { DevHistory } from "../service/dev/devHistory";
import { DevTranscript } from "../service/dev/devTranscript";
import type { IStartupView } from "../service/dev/startupScreen";

const ctx = { project: "mon-app", readyAt: "16:48", reloads: 0 };

const startupView: IStartupView = {
  schema: 1,
  ready: true,
  durationMs: 1200,
  version: "10.0.0",
  environment: "development",
  open: [],
  notices: [],
  listening: [],
  frontend: null,
  modules: { loaded: 3, gated: [], failed: 0 },
  journal: { warnings: 0, errors: 0, criticals: [] },
  data: [],
  processes: null,
  firewall: null,
  supervised: true,
  inspector: null,
};

function transcriptOf(lines: string[], maxEntries?: number): DevTranscript {
  const t = new DevTranscript(maxEntries ? { maxEntries } : {});
  for (const l of lines) t.ingest("server", "out", `${l}\n`);
  return t;
}

function model(
  transcript: IFrameModel["transcript"],
  patch: Partial<IFrameModel> = {},
): IFrameModel {
  return {
    transcript,
    anchor: null,
    status: { view: null, context: ctx, phase: "booting" },
    color: false,
    charset: "unicode",
    mark: brandMark("unicode", false),
    ...patch,
  };
}

const range = (n: number, from = 1): string[] =>
  Array.from({ length: n }, (_, i) => `l${i + from}`);

describe("renderFrame — zones", () => {
  it("en direct : exactement rows lignes, le journal suit la fin, la barre en bas", () => {
    const frame = renderFrame(model(transcriptOf(range(10))), {
      columns: 40,
      rows: 5,
    });
    expect(frame.lines).to.deep.equal([
      "l7",
      "l8",
      "l9",
      "l10",
      "mon-app · démarrage…",
    ]);
    expect(frame.cursor).to.equal(null);
  });

  it("historique court, en direct : la page s'écrit depuis le HAUT, comme dans un terminal", () => {
    const frame = renderFrame(model(transcriptOf(["a"]), { status: null }), {
      columns: 20,
      rows: 3,
    });
    expect(frame.lines).to.deep.equal(["a", "", ""]);
    expect(frame.origins?.map((o) => o !== null)).to.deep.equal([
      true,
      false,
      false,
    ]);
  });

  it("serveur prêt : la barre est le bloc d'état, ou sa ligne si la place manque", () => {
    const status = { view: startupView, context: ctx, phase: "ready" as const };
    const tall = renderFrame(model(transcriptOf(range(50)), { status }), {
      columns: 100,
      rows: 30,
    });
    // Le bloc : un filet puis la marque du logo.
    expect(tall.lines.at(-7)).to.equal("─".repeat(99));
    const short = renderFrame(model(transcriptOf(range(50)), { status }), {
      columns: 60,
      rows: 10,
    });
    // La ligne seule s'ouvre aussi sur son filet : elle ne doit jamais se
    // lire comme la suite du journal (même barre qu'en rendu inline).
    expect(short.lines.at(-1)).to.include("mon-app");
    expect(short.lines.at(-2)).to.equal("─".repeat(59));
    expect(short.lines.at(-3)).to.equal("l50");
  });

  it("rechargement : la barre GARDE le bloc du dernier bilan, sa ligne d'état dit la phase", () => {
    for (const [phase, label] of [
      ["building", "construction…"],
      ["restarting", "redémarrage…"],
      ["crashed", "arrêté"],
    ] as const) {
      const status = { view: startupView, context: ctx, phase };
      const tall = renderFrame(model(transcriptOf(range(50)), { status }), {
        columns: 100,
        rows: 30,
      });
      expect(tall.lines.at(-7), phase).to.equal("─".repeat(99));
      const bar = tall.lines.slice(-6).join("\n");
      expect(bar, phase).to.include(label);
      expect(bar, phase).to.not.include("prêt à");
      // La ligne seule (terminal bas) dit aussi la phase.
      const short = renderFrame(model(transcriptOf(range(50)), { status }), {
        columns: 100,
        rows: 10,
      });
      expect(short.lines.at(-1), phase).to.include(label);
    }
  });

  it("l'invite se place entre journal et barre, le curseur dessus", () => {
    const frame = renderFrame(
      model(transcriptOf(range(10)), {
        prompt: { lines: ["❯ sta"], cursor: { row: 0, column: 5 } },
      }),
      { columns: 40, rows: 5 },
    );
    expect(frame.lines).to.deep.equal([
      "l8",
      "l9",
      "l10",
      "❯ sta",
      "mon-app · démarrage…",
    ]);
    expect(frame.cursor).to.deep.equal({ row: 3, column: 5 });
  });
});

describe("renderFrame — largeur", () => {
  it("ne rend JAMAIS une ligne plus large que columns - 1", () => {
    const hostile = [
      "漢字".repeat(60),
      "👍🏽".repeat(60),
      `\x1b[31m${"x".repeat(300)}\x1b[0m`,
      "é".repeat(200),
      "⚠️ ok",
      "",
    ];
    const status = { view: startupView, context: ctx, phase: "ready" as const };
    for (const columns of [2, 3, 10, 41, 72, 80, 133]) {
      for (const rows of [1, 4, 25]) {
        for (const s of [null, status]) {
          const frame = renderFrame(
            model(transcriptOf(hostile), { status: s }),
            { columns, rows },
          );
          expect(frame.lines).to.have.length(rows);
          for (const line of frame.lines) {
            expect(
              visibleWidth(line),
              `${columns}×${rows} : ${JSON.stringify(line)}`,
            ).to.be.at.most(columns - 1);
          }
        }
      }
    }
  });

  it("replie une ligne longue sans perdre de texte, et retire l'effacement de ligne", () => {
    const frame = renderFrame(
      model(transcriptOf(["\x1b[2Kabcdefghij"]), { status: null }),
      { columns: 5, rows: 3 },
    );
    expect(frame.lines).to.deep.equal(["abcd", "efgh", "ij"]);
  });
});

describe("renderFrame — fenêtre ancrée sur un seq", () => {
  it("ne glisse pas quand des lignes arrivent ; l'indicateur les compte", () => {
    const t = transcriptOf(range(20));
    const anchor = { seq: 10, below: 0 };
    const size = { columns: 40, rows: 4 };
    const before = renderFrame(model(t, { anchor, status: null }), size);
    expect(before.lines).to.deep.equal([
      "l8",
      "l9",
      "l10",
      "↑ 10 nouvelles lignes — Fin",
    ]);
    t.ingest("server", "out", "l21\nl22\n");
    const after = renderFrame(model(t, { anchor, status: null }), size);
    expect(after.lines).to.deep.equal([
      "l8",
      "l9",
      "l10",
      "↑ 12 nouvelles lignes — Fin",
    ]);
  });

  it("numérotation partagée entre canaux : l'indicateur compte les lignes du canal, pas l'écart des numéros", () => {
    const history = new DevHistory();
    for (const l of range(20)) {
      history.ingest("server", "out", `${l}\n`);
      history.ingest("vite:default", "out", `v${l}\n`);
    }
    const t = history.channel("server");
    if (t === undefined) throw new Error("canal server absent");
    // l10 porte le numéro 19 (deux canaux entrelacés) ; dix lignes du
    // serveur le suivent, dont les numéros s'étalent jusqu'à 39.
    const anchor = { seq: 19, below: 0 };
    expect(t.at(t.indexOf(19))?.text).to.equal("l10");
    const frame = renderFrame(model(t, { anchor, status: null }), {
      columns: 40,
      rows: 4,
    });
    expect(frame.lines).to.deep.equal([
      "l8",
      "l9",
      "l10",
      "↑ 10 nouvelles lignes — Fin",
    ]);
  });

  it("below cache les dernières lignes repliées de l'entrée d'ancrage", () => {
    const t = transcriptOf(["avant", "abcdefghij"]);
    const frame = renderFrame(
      model(t, { anchor: { seq: 2, below: 1 }, status: null }),
      { columns: 5, rows: 3 },
    );
    // « avant » se replie en « avan » + « t » ; « ij » est caché sous la fenêtre.
    expect(frame.lines).to.deep.equal(["t", "abcd", "efgh"]);
  });

  it("ancre évincée : la fenêtre montre le plus ancien encore retenu", () => {
    const t = transcriptOf(range(10), 5);
    const frame = renderFrame(
      model(t, { anchor: { seq: 2, below: 0 }, status: null }),
      { columns: 40, rows: 3 },
    );
    // L'indicateur compte ce qui reste ATTEIGNABLE sous l'ancre (l6 à l10),
    // pas les lignes évincées : un anneau qui partage sa numérotation avec
    // d'autres canaux ne sait pas combien des numéros perdus étaient à lui.
    expect(frame.lines).to.deep.equal([
      "l6",
      "l7",
      "↑ 5 nouvelles lignes — Fin",
    ]);
  });

  it("jeu ASCII : l'indicateur n'emploie que de l'ASCII", () => {
    const t = transcriptOf(range(3));
    const frame = renderFrame(
      model(t, {
        anchor: { seq: 2, below: 0 },
        status: null,
        charset: "ascii",
      }),
      { columns: 40, rows: 2 },
    );
    expect(frame.lines.at(-1)).to.equal("^ 1 nouvelle ligne - Fin");
  });
});

describe("FrameHeights — mémoïsées par largeur", () => {
  it("une hauteur par entrée, invalidées au changement de largeur, élaguées après éviction", () => {
    const t = transcriptOf(["abcdefghij", "ab"]);
    const heights = new FrameHeights();
    const entry = t.at(0);
    if (!entry) throw new Error("entrée absente");
    expect(heights.height(entry, 4)).to.equal(3);
    expect(heights.height(entry, 4)).to.equal(3);
    expect(heights.size).to.equal(1);
    expect(heights.height(entry, 10)).to.equal(1);
    expect(heights.size).to.equal(1);
    renderFrame(model(t, { heights, status: null }), { columns: 5, rows: 4 });
    expect(heights.size).to.equal(2);
    heights.prune(2);
    expect(heights.size).to.equal(1);
  });

  it("les lignes repliées d'une image servent à la suivante, puis s'oublient hors de l'écran (#896)", () => {
    const t = transcriptOf(["abcdefghij", "ab"]);
    const heights = new FrameHeights();
    const entry = t.at(0);
    if (!entry) throw new Error("entrée absente");
    const first = heights.lines(entry, 4);
    expect(first).to.deep.equal(["abcd", "efgh", "ij"]);
    heights.endFrame();
    // Affichée à l'image précédente : pas repliée de nouveau.
    expect(heights.lines(entry, 4)).to.equal(first);
    heights.endFrame();
    heights.endFrame();
    // Une image sans elle : la fenêtre l'a oubliée, bornée par l'écran.
    const again = heights.lines(entry, 4);
    expect(again).to.deep.equal(first);
    expect(again).not.to.equal(first);
    // Une autre largeur ne rend jamais les lignes d'avant.
    heights.endFrame();
    expect(heights.lines(entry, 5)).to.deep.equal(["abcde", "fghij"]);
  });
});

describe("StatusBarCache — la barre rejouée tant qu'elle ne change pas (#896)", () => {
  // Le statut est reconstruit à chaque image, comme le fait DevTerminal.
  const ready = (patch: Partial<IFrameStatus> = {}): IFrameStatus => ({
    view: startupView,
    context: { ...ctx },
    phase: "ready",
    notice: null,
    activity: { elapsedMs: Date.now(), frame: "⠋" },
    ...patch,
  });
  const runtime = { rssBytes: 200 * 1024 * 1024, cpuPercent: 2, eluPercent: 3 };
  // La marque est STABLE dans DevTerminal ; le cache la compare par identité.
  const mark = brandMark("unicode", false);

  it("rend, image après image, exactement ce que rend la barre sans cache", () => {
    const t = transcriptOf(range(30));
    const cache = new StatusBarCache();
    const steps: [IFrameStatus, { columns: number; rows: number }, boolean][] =
      [
        [ready(), { columns: 80, rows: 16 }, true],
        [ready(), { columns: 80, rows: 16 }, true],
        [
          ready({ context: { ...ctx, reloads: 3 } }),
          { columns: 80, rows: 16 },
          true,
        ],
        [
          ready({ context: { ...ctx, reloads: 3, runtime } }),
          { columns: 80, rows: 16 },
          true,
        ],
        [
          ready({ context: { ...ctx, reloads: 3, runtime } }),
          { columns: 50, rows: 16 },
          true,
        ],
        [
          ready({ context: { ...ctx, reloads: 3, runtime } }),
          { columns: 50, rows: 6 },
          true,
        ],
        [
          ready({ context: { ...ctx, reloads: 3, runtime } }),
          { columns: 50, rows: 6 },
          false,
        ],
        [
          ready({ activity: { issue: "1 module en échec" } }),
          { columns: 80, rows: 16 },
          true,
        ],
        [
          ready({ notice: "copié", context: { ...ctx, help: "copié" } }),
          { columns: 80, rows: 16 },
          true,
        ],
        [
          ready({
            phase: "building",
            activity: { elapsedMs: 1200, frame: "⠋" },
          }),
          { columns: 80, rows: 16 },
          true,
        ],
        [
          ready({
            phase: "building",
            activity: { elapsedMs: 2400, frame: "⠙" },
          }),
          { columns: 80, rows: 16 },
          true,
        ],
        [
          ready({ view: null, phase: "crashed" }),
          { columns: 80, rows: 16 },
          true,
        ],
        [ready(), { columns: 80, rows: 16 }, true],
      ];
    steps.forEach(([status, size, color], i) => {
      const cached = renderFrame(
        model(t, { status, color, mark, statusBar: cache }),
        size,
      );
      const fresh = renderFrame(model(t, { status, color, mark }), size);
      expect(cached.lines, `image ${i}`).to.deep.equal(fresh.lines);
    });
  });

  it("recomposée, une ligne inchangée n'est reprise qu'à la MÊME largeur (#903)", () => {
    // La ligne du projet ne dépend pas de la largeur : composée pareil à 120
    // et à 24 colonnes, elle doit pourtant être recoupée à 24.
    const t = transcriptOf(range(5));
    const cache = new StatusBarCache();
    const status = ready({ context: { ...ctx, runtime } });
    for (const columns of [120, 24, 120]) {
      const size = { columns, rows: 16 };
      const cached = renderFrame(
        model(t, { status, mark, statusBar: cache }),
        size,
      );
      const fresh = renderFrame(model(t, { status, mark }), size);
      expect(cached.lines, `${columns} colonnes`).to.deep.equal(fresh.lines);
    }
    // Le contrat lui-même : même composition, autre largeur → à remesurer.
    const size = { columns: 80, rows: 16 };
    const m = model(t, { status, mark, statusBar: cache });
    const long = "x".repeat(60);
    cache.store(m, size, undefined, [long], [long], 80);
    expect(cache.fittedLine(0, long, 80)).to.equal(long);
    expect(cache.fittedLine(0, long, 24)).to.equal(undefined);
    expect(cache.fittedLine(0, "y", 80)).to.equal(undefined);
  });

  it("serveur prêt : un statut reconstruit, même horloge ou toupie différente, rejoue la barre", () => {
    const t = transcriptOf(range(5));
    const cache = new StatusBarCache();
    const size = { columns: 80, rows: 16 };
    renderFrame(model(t, { status: ready(), mark, statusBar: cache }), size);
    const next = model(t, {
      status: ready({ activity: { elapsedMs: 999_999, frame: "⠙" } }),
      mark,
      statusBar: cache,
    });
    expect(cache.lookup(next, size, undefined)).not.to.equal(undefined);
    const other = model(t, {
      status: ready({ context: { ...ctx, reloads: 1 } }),
      mark,
      statusBar: cache,
    });
    expect(cache.lookup(other, size, undefined)).to.equal(undefined);
  });
});

describe("diffFrame", () => {
  it("tout au premier dessin ou si la hauteur change, sinon les seules lignes changées", () => {
    const a = { lines: ["x", "y", "z"], cursor: null };
    const b = { lines: ["x", "Y", "z"], cursor: null };
    expect(diffFrame(null, a)).to.have.length(3);
    expect(diffFrame(a, b)).to.deep.equal([{ row: 1, text: "Y" }]);
    expect(diffFrame(a, a)).to.deep.equal([]);
    expect(diffFrame(a, { lines: ["x", "y"], cursor: null })).to.have.length(2);
  });
});

describe("diffFrameScrolled — le terminal fait défiler le journal (#903, D2)", () => {
  // Un journal de 4 lignes sur une image de 5 : la dernière est la barre.
  const image = (seqs: readonly (number | null)[], bar = "barre") => ({
    lines: [...seqs.map((n) => (n === null ? "" : `l${n}`)), bar],
    cursor: null,
    origins: [
      ...seqs.map((n) => (n === null ? null : { seq: n, column: 0 })),
      null,
    ],
    journalRows: seqs.length,
  });

  it("des lignes arrivent en direct : défiler vers le haut, n'écrire que les neuves", () => {
    const d = diffFrameScrolled(image([1, 2, 3, 4]), image([3, 4, 5, 6]));
    expect(d.shift).to.equal(2);
    expect(d.changes).to.deep.equal([
      { row: 2, text: "l5" },
      { row: 3, text: "l6" },
    ]);
  });

  it("on remonte : défiler vers le bas, seule la ligne du haut s'écrit", () => {
    const d = diffFrameScrolled(image([5, 6, 7, 8]), image([4, 5, 6, 7]));
    expect(d.shift).to.equal(-1);
    expect(d.changes).to.deep.equal([{ row: 0, text: "l4" }]);
  });

  it("une ligne libérée par le défilement compte pour vide ; hors du journal, le diff ordinaire", () => {
    const d = diffFrameScrolled(
      image([1, 2, 3, 4]),
      image([2, 3, 4, null], "autre barre"),
    );
    expect(d.shift).to.equal(1);
    expect(d.changes).to.deep.equal([{ row: 4, text: "autre barre" }]);
  });

  it("défiler ne coûterait pas moins : pas de défilement, les lignes changées", () => {
    const next = image([2, 3, 4, 5]);
    // Tout le journal surligné : le décalage se retrouve, rien ne coïncide.
    const lit = {
      ...next,
      lines: next.lines.map((l, i) => (i < 4 ? `[${l}]` : l)),
    };
    const d = diffFrameScrolled(image([1, 2, 3, 4]), lit);
    expect(d.shift).to.equal(0);
    expect(d.changes).to.deep.equal(diffFrame(image([1, 2, 3, 4]), lit));
  });

  it("premier dessin, autre hauteur, autre région ou rien de retrouvé : jamais de défilement", () => {
    const a = image([1, 2, 3, 4]);
    expect(diffFrameScrolled(null, a).shift).to.equal(0);
    expect(diffFrameScrolled(null, a).changes).to.have.length(5);
    expect(diffFrameScrolled(a, image([2, 3, 4])).shift).to.equal(0);
    expect(
      diffFrameScrolled(a, { ...image([2, 3, 4, 5]), journalRows: 3 }).shift,
    ).to.equal(0);
    expect(diffFrameScrolled(a, image([9, 10, 11, 12])).shift).to.equal(0);
    const plain = { lines: a.lines, cursor: null };
    expect(diffFrameScrolled(plain, plain).shift).to.equal(0);
  });

  it("renderFrame dit la hauteur du journal à l'écran, invite et barre exclues", () => {
    const frame = renderFrame(
      model(transcriptOf(range(30)), {
        prompt: { lines: ["❯ "], cursor: { row: 0, column: 2 } },
      }),
      { columns: 30, rows: 10 },
    );
    const below = frame.lines.length - (frame.journalRows ?? 0);
    expect(frame.journalRows).to.be.greaterThan(2);
    expect(frame.lines[(frame.journalRows ?? 0) - 1]).to.equal("l30");
    expect(below).to.be.greaterThan(1);
  });
});

describe("scrollAnchor — défiler en lignes d'écran", () => {
  // 10 entrées, 5 lignes dont la barre : 4 lignes de journal en direct, 3
  // une fois remonté (l'indicateur prend la sienne).
  const size = { columns: 40, rows: 5 };
  const journalOf = (m: IFrameModel): readonly string[] =>
    renderFrame(m, size).lines.filter(
      (l) => /^l\d+$/.test(l) || l === "" || l.startsWith("aaaa"),
    );

  it("remonter d'une ligne ancre la fenêtre, redescendre d'une revient au direct", () => {
    const t = transcriptOf(range(10));
    const up = scrollAnchor(model(t), size, 1);
    expect(up).to.deep.equal({ seq: 9, below: 0 });
    expect(renderFrame(model(t, { anchor: up }), size).lines).to.deep.equal([
      "l7",
      "l8",
      "l9",
      "↑ 1 nouvelle ligne — Fin",
      "mon-app · démarrage…",
    ]);
    expect(scrollAnchor(model(t, { anchor: up }), size, -1)).to.equal(null);
  });

  it("borné en haut : la PREMIÈRE ligne de l'historique reste visible (Début)", () => {
    const t = transcriptOf(range(10));
    const top = scrollAnchor(model(t), size, 1000);
    expect(top).to.deep.equal(topAnchor(model(t), size));
    expect(journalOf(model(t, { anchor: top }))).to.deep.equal([
      "l1",
      "l2",
      "l3",
    ]);
    // Plus haut que le haut : rien ne bouge.
    expect(scrollAnchor(model(t, { anchor: top }), size, 5)).to.deep.equal(top);
  });

  it("redescendre au-delà du bas revient au direct", () => {
    const t = transcriptOf(range(10));
    const top = topAnchor(model(t), size);
    expect(scrollAnchor(model(t, { anchor: top }), size, -1000)).to.equal(null);
  });

  it("tout tient dans la fenêtre : rien à faire défiler", () => {
    const t = transcriptOf(range(2));
    expect(scrollAnchor(model(t), size, 3)).to.equal(null);
    expect(topAnchor(model(t), size)).to.equal(null);
  });

  it("une entrée repliée se parcourt ligne à ligne", () => {
    // 40 colonnes → 39 de repli : 100 « a » = 3 lignes d'écran.
    const t = transcriptOf([...range(6), "a".repeat(100)]);
    const one = scrollAnchor(model(t), size, 1);
    expect(one).to.deep.equal({ seq: 7, below: 1 });
    const two = scrollAnchor(model(t, { anchor: one }), size, 1);
    expect(two).to.deep.equal({ seq: 7, below: 2 });
    const three = scrollAnchor(model(t, { anchor: two }), size, 1);
    expect(three).to.deep.equal({ seq: 6, below: 0 });
  });

  it("remonté, des lignes qui arrivent ne déplacent PAS la fenêtre (rechargement à chaud)", () => {
    const t = transcriptOf(range(10));
    const anchor = scrollAnchor(model(t), size, 4);
    const before = journalOf(model(t, { anchor }));
    for (const l of range(50, 11)) t.ingest("server", "out", `${l}\n`);
    expect(journalOf(model(t, { anchor }))).to.deep.equal(before);
    expect(renderFrame(model(t, { anchor }), size).lines.at(-2)).to.equal(
      "↑ 54 nouvelles lignes — Fin",
    );
  });

  it("ancre évincée de l'historique : repart du haut", () => {
    const t = transcriptOf(range(10), 5);
    const evicted = { seq: 2, below: 0 };
    expect(scrollAnchor(model(t, { anchor: evicted }), size, 1)).to.deep.equal(
      topAnchor(model(t), size),
    );
  });
});

describe("floorSeq — la page propre d'ESC[2J", () => {
  const size = { columns: 40, rows: 5 };

  it("en direct, rien d'antérieur au plancher ne s'affiche", () => {
    const t = transcriptOf(range(10));
    const frame = renderFrame(model(t, { floorSeq: 8 }), size);
    // La page propre du serveur prêt part du haut — elle ne saute plus.
    expect(frame.lines).to.deep.equal([
      "l9",
      "l10",
      "",
      "",
      "mon-app · démarrage…",
    ]);
  });

  it("remonté, le plancher est dépassé comme l'historique d'un terminal", () => {
    const t = transcriptOf(range(10));
    const anchor = scrollAnchor(model(t, { floorSeq: 8 }), size, 1);
    expect(
      renderFrame(model(t, { floorSeq: 8, anchor }), size).lines.slice(0, 3),
    ).to.deep.equal(["l7", "l8", "l9"]);
  });
});

describe("frameJournalRows — la page de PgUp/PgDn", () => {
  it("la hauteur que l'image donne au journal", () => {
    const t = transcriptOf(range(10));
    expect(frameJournalRows(model(t), { columns: 40, rows: 5 })).to.equal(4);
    expect(
      frameJournalRows(model(t, { status: null }), { columns: 40, rows: 5 }),
    ).to.equal(5);
  });
});

describe("renderFrame — la vue unique lit les canaux fusionnés", () => {
  it("même image que l'anneau unique d'avant, en direct comme remonté", () => {
    const channels = ["server", "supervisor", "vite:default"];
    const single = new DevTranscript({ now: () => 0 });
    const history = new DevHistory({ now: () => 0 });
    for (let p = 0; p < 120; p++) {
      const channel = channels[(p * 7) % 3] ?? "server";
      const text = p % 11 === 0 ? `${"x".repeat(70)} ${p}\n` : `l${p}\n`;
      single.ingest(channel, "out", text);
      history.ingest(channel, "out", text);
    }
    const merged = history.merge(() => true);
    const size = { columns: 40, rows: 12 };
    const anchors = [null, { seq: 5, below: 0 }, { seq: 60, below: 1 }];
    for (const anchor of anchors) {
      expect(
        renderFrame(model(merged, { anchor, status: null }), size).lines,
        JSON.stringify(anchor),
      ).to.deep.equal(
        renderFrame(model(single, { anchor, status: null }), size).lines,
      );
    }
  });
});

describe("renderFrame — la ligne d'onglets (#903)", () => {
  const tabs = {
    active: 0,
    items: [
      { title: "serveur", unseen: 0, alert: false },
      { title: "vite", unseen: 5, alert: false },
    ],
  };
  const size = { columns: 40, rows: 10 };

  it("en bas, sous le journal qui perd une ligne et une marge vide ; ses colonnes disent quel onglet un clic vise", () => {
    const t = transcriptOf(range(30));
    const frame = renderFrame(model(t, { status: null, tabs }), size);
    expect(frame.lines).to.have.length(10);
    expect(frame.tabs?.row).to.equal(9);
    expect(frame.lines[9]).to.equal("[1 serveur]│ 2 vite ·5 │");
    // La marge : une ligne vide entre le journal et les onglets, hors journal.
    expect(frame.lines[8]).to.equal("");
    expect(frame.origins?.[8]).to.equal(null);
    expect(frame.lines[7]).to.equal("l30");
    expect(frame.origins?.[9]).to.equal(null);
    expect(frame.tabs?.spans).to.deep.equal([
      { start: 0, end: 11, index: 0 },
      { start: 12, end: 23, index: 1 },
    ]);
    expect(frameJournalRows(model(t, { status: null, tabs }), size)).to.equal(
      8,
    );
    expect(frameJournalRows(model(t, { status: null }), size)).to.equal(10);
  });

  it("en couleur, sans voile connu : les autres atténués, l'actif ▎ bleu et titre gras, une barre │ après chacun ; compteur caché rouge sur une erreur", () => {
    const frame = renderFrame(
      model(transcriptOf(range(3)), {
        status: null,
        color: true,
        tabs: {
          active: 1,
          items: [
            { title: "serveur", unseen: 2, alert: true },
            { title: "vite", unseen: 0, alert: false },
          ],
        },
      }),
      size,
    );
    expect(frame.lines[frame.tabs?.row ?? -1]).to.equal(
      " \x1b[2m1 serveur\x1b[22m\x1b[31m ·2\x1b[39m \x1b[2m│\x1b[22m\x1b[34m▎\x1b[39m\x1b[2m2\x1b[22m \x1b[1mvite\x1b[22m \x1b[2m│\x1b[22m\x1b[0m",
    );
  });

  it("trop bas pour tout : la barre gagne, la ligne d'onglets part avant elle", () => {
    const frame = renderFrame(model(transcriptOf(range(3)), { tabs }), {
      columns: 40,
      rows: 1,
    });
    expect(frame.lines).to.have.length(1);
    expect(frame.tabs).to.equal(undefined);
    expect(frame.lines.join("\n")).to.not.include("serveur");
  });

  const many = (active: number, alertAt = -1) => ({
    active,
    items: Array.from({ length: 6 }, (_, i) => ({
      title: `a${i + 1}`,
      unseen: i === alertAt ? 1 : 0,
      alert: i === alertAt,
    })),
  });

  it("trop d'onglets pour la largeur : une fenêtre autour de l'actif, « ‹ +2 » compte les cachés, et un clic sur la marque vise le voisin", () => {
    const frame = renderFrame(
      model(transcriptOf(range(3)), { status: null, tabs: many(3) }),
      { columns: 36, rows: 10 },
    );
    expect(frame.lines[frame.tabs?.row ?? -1]).to.equal(
      " ‹ +2 │ 3 a3 │[4 a4]│ 5 a5 │ 6 a6 │",
    );
    expect(frame.tabs?.spans).to.deep.equal([
      { start: 0, end: 6, index: 1 },
      { start: 7, end: 13, index: 2 },
      { start: 14, end: 20, index: 3 },
      { start: 21, end: 27, index: 4 },
      { start: 28, end: 34, index: 5 },
    ]);
  });

  it("l'actif au bout de la ligne : la fenêtre s'élargit vers la gauche", () => {
    const frame = renderFrame(
      model(transcriptOf(range(3)), { status: null, tabs: many(5) }),
      { columns: 34, rows: 10 },
    );
    expect(frame.lines[frame.tabs?.row ?? -1]).to.equal(
      " ‹ +3 │ 4 a4 │ 5 a5 │[6 a6]│",
    );
  });

  it("une erreur dans un onglet caché par le débordement met sa marque au rouge", () => {
    const frame = renderFrame(
      model(transcriptOf(range(3)), {
        status: null,
        color: true,
        tabs: many(0, 5),
      }),
      { columns: 24, rows: 10 },
    );
    expect(frame.lines[frame.tabs?.row ?? -1]).to.equal(
      "\x1b[34m▎\x1b[39m\x1b[2m1\x1b[22m \x1b[1ma1\x1b[22m \x1b[2m│\x1b[22m \x1b[2m2 a2\x1b[22m \x1b[2m│\x1b[22m\x1b[1;31m +4 › \x1b[0m",
    );
  });

  it("un onglet dont le travail est fini porte ✓ ou ✗ DEVANT son titre", () => {
    const frame = renderFrame(
      model(transcriptOf(range(3)), {
        status: null,
        tabs: {
          active: 0,
          items: [
            { title: "serveur", unseen: 0, alert: false },
            { title: "agent", unseen: 0, alert: false, outcome: "ok" },
            { title: "build", unseen: 0, alert: false, outcome: "failed" },
          ],
        },
      }),
      size,
    );
    expect(frame.lines[frame.tabs?.row ?? -1]).to.equal(
      "[1 serveur]│ ✓ 2 agent │ ✗ 3 build │",
    );
  });

  it("en couleur, ✓ en vert et ✗ en rouge, devant le titre — sans gras", () => {
    const frame = renderFrame(
      model(transcriptOf(range(3)), {
        status: null,
        color: true,
        tabs: {
          active: 1,
          items: [
            { title: "serveur", unseen: 0, alert: false },
            { title: "agent", unseen: 0, alert: false, outcome: "ok" },
            { title: "build", unseen: 0, alert: false, outcome: "failed" },
          ],
        },
      }),
      size,
    );
    const line = frame.lines[frame.tabs?.row ?? -1] ?? "";
    expect(line).to.include(
      "\x1b[34m▎\x1b[39m\x1b[32m✓ \x1b[39m\x1b[2m2\x1b[22m \x1b[1magent\x1b[22m ",
    );
    expect(line).to.include(" \x1b[31m✗ \x1b[39m\x1b[2m3 build\x1b[22m ");
  });

  it("voile connu : toute la ligne sous le voile de la barre, l'actif sous le sien, jusqu'au bout de la ligne", () => {
    const frame = renderFrame(
      model(transcriptOf(range(3)), {
        status: null,
        color: true,
        tabPalette: { bar: "48;2;48;48;48", active: "48;2;32;57;84" },
        tabs: {
          active: 1,
          items: [
            { title: "serveur", unseen: 0, alert: false },
            { title: "vite", unseen: 0, alert: false },
          ],
        },
      }),
      { columns: 40, rows: 10 },
    );
    const line = frame.lines[frame.tabs?.row ?? -1] ?? "";
    expect(line.startsWith("\x1b[48;2;48;48;48m")).to.equal(true);
    expect(line).to.include(
      "\x1b[48;2;32;57;84m\x1b[34m▎\x1b[39m\x1b[2m2\x1b[22m \x1b[1mvite\x1b[22m \x1b[48;2;48;48;48m",
    );
    // Aucune remise à zéro avant la fin : le voile tient toute la ligne.
    expect(line.indexOf("\x1b[0m")).to.equal(line.length - 4);
    expect(visibleWidth(line)).to.equal(39);
  });

  it("frontière des groupes : ┃ entre les onglets fixes et ceux ouverts à la volée", () => {
    const frame = renderFrame(
      model(transcriptOf(range(3)), {
        status: null,
        tabs: {
          active: 0,
          items: [
            { title: "serveur", unseen: 0, alert: false },
            { title: "vite", unseen: 0, alert: false },
            { title: "build", unseen: 0, alert: false, adHoc: true },
            { title: "env", unseen: 0, alert: false, adHoc: true },
          ],
        },
      }),
      size,
    );
    expect(frame.lines[frame.tabs?.row ?? -1]).to.equal(
      "[1 serveur]│ 2 vite ┃ 3 build │ 4 env │",
    );
  });

  it("le filet de l'invite, collé à la ligne d'onglets, se raccorde à ses barres (┴, ┸) — jamais à travers une bande", () => {
    const tabs = {
      active: 0,
      items: [
        { title: "serveur", unseen: 0, alert: false },
        { title: "build", unseen: 0, alert: false, adHoc: true },
      ],
    };
    const prompt = {
      lines: ["─".repeat(30), "❯ "],
      cursor: { row: 1, column: 2 },
      ruled: true,
    };
    const frame = renderFrame(
      model(transcriptOf(range(3)), { status: null, tabs, prompt }),
      { columns: 31, rows: 10 },
    );
    const row = frame.tabs?.row ?? -1;
    expect(frame.lines[row]).to.equal("[1 serveur]┃ 2 build │");
    expect(frame.lines[row + 1]).to.equal("───────────┸─────────┴────────");
    // Une bande entre les deux : le filet reste droit.
    const banded = renderFrame(
      model(transcriptOf(range(3)), {
        status: null,
        tabs,
        prompt,
        band: { height: () => 1, render: () => ["bande"] },
      }),
      { columns: 31, rows: 10 },
    );
    expect(banded.lines).to.include("─".repeat(30));
    // Une invite sans filet déclaré : rien n'est redessiné.
    const plain = renderFrame(
      model(transcriptOf(range(3)), {
        status: null,
        tabs,
        prompt: { lines: ["❯ "], cursor: { row: 0, column: 2 } },
      }),
      { columns: 31, rows: 10 },
    );
    expect(plain.lines.some((l) => l.includes("┸"))).to.equal(false);
  });
});

describe("renderFrame — la bande (#903)", () => {
  it("l'aide se replie sur une colonne quand deux ne tiennent pas, et demande alors toute sa hauteur", () => {
    const help = helpBand({
      charset: "unicode",
      color: false,
      mouse: true,
      close: () => {},
    });
    expect(help.height(120)).to.equal(7);
    expect(help.height(40)).to.equal(12);
    const narrow = help.render({
      kind: "band",
      row: 0,
      column: 0,
      width: 40,
      height: 12,
    });
    expect(narrow).to.have.length(12);
    expect(narrow.join("\n")).to.include("arrêter le serveur");
    const wide = help.render({
      kind: "band",
      row: 0,
      column: 0,
      width: 120,
      height: 7,
    });
    expect(wide).to.have.length(7);
    expect(wide.join("\n")).to.include("arrêter le serveur");
    expect(wide.join("\n")).to.include("redessiner l'écran");
  });

  const band = (height: number, drawn: readonly string[]) => ({
    height: () => height,
    render: () => drawn,
  });

  it("sous le journal, de la hauteur demandée : une bande courte est complétée, jamais rendue au journal", () => {
    const t = transcriptOf(range(30));
    const frame = renderFrame(
      model(t, { status: null, band: band(3, ["b1", "b2"]) }),
      { columns: 40, rows: 12 },
    );
    expect(frame.lines).to.have.length(12);
    expect(frame.lines.slice(8)).to.deep.equal(["l30", "b1", "b2", ""]);
    expect(frame.band).to.deep.equal({ row: 9, height: 3 });
    expect(frame.origins?.[9]).to.equal(null);
  });

  it("un tiers de l'écran au plus : une bande trop longue est coupée, l'image garde ses lignes", () => {
    const drawn = Array.from({ length: 10 }, (_, i) => `b${i + 1}`);
    const frame = renderFrame(
      model(transcriptOf(range(30)), { status: null, band: band(10, drawn) }),
      { columns: 40, rows: 12 },
    );
    expect(frame.lines).to.have.length(12);
    expect(frame.lines.slice(8)).to.deep.equal(["b1", "b2", "b3", "b4"]);
    expect(frame.band).to.deep.equal({ row: 8, height: 4 });
  });

  it("sous la ligne d'onglets, collée à elle ; la hauteur demandée lit la largeur", () => {
    let asked = -1;
    const frame = renderFrame(
      model(transcriptOf(range(30)), {
        status: null,
        tabs: {
          active: 0,
          items: [
            { title: "serveur", unseen: 0, alert: false },
            { title: "vite", unseen: 0, alert: false },
          ],
        },
        band: {
          height: (width: number) => {
            asked = width;
            return 2;
          },
          render: () => ["b1", "b2"],
        },
      }),
      { columns: 40, rows: 10 },
    );
    expect(asked).to.equal(39);
    expect(frame.tabs?.row).to.equal(7);
    expect(frame.band).to.deep.equal({ row: 8, height: 2 });
    expect(frame.lines.slice(5)).to.deep.equal([
      "l30",
      "",
      "[1 serveur]│ 2 vite │",
      "b1",
      "b2",
    ]);
  });
});

describe("renderFrame — la mise en page gardée d'une image à l'autre (#903)", () => {
  it("se refait dès qu'UNE entrée change : une image a toujours ses rows lignes, la bande sa largeur", () => {
    const t = transcriptOf(range(30));
    const widths: number[] = [];
    const band = {
      height: () => 1,
      render: (region: { width: number }) => {
        widths.push(region.width);
        return ["b"];
      },
    };
    const base = { status: null, band };
    renderFrame(model(t, base), { columns: 40, rows: 9 });
    let frame = renderFrame(model(t, base), { columns: 40, rows: 12 });
    expect(frame.lines).to.have.length(12);
    expect(frame.band).to.deep.equal({ row: 11, height: 1 });
    renderFrame(model(t, base), { columns: 30, rows: 12 });
    expect(widths).to.deep.equal([39, 39, 29]);
    const prompt = { lines: ["❯"], cursor: { row: 0, column: 1 } };
    // L'invite arrive avec une autre largeur, puis part SEULE.
    renderFrame(model(t, { ...base, prompt }), { columns: 31, rows: 12 });
    frame = renderFrame(model(t, base), { columns: 31, rows: 12 });
    expect(frame.lines).to.have.length(12);
    expect(frame.band).to.deep.equal({ row: 11, height: 1 });
  });
});

describe("renderFrame — la marque du framework en tête de la ligne d'onglets (#538)", () => {
  const tabs = {
    active: 0,
    items: [
      { title: "serveur", unseen: 0, alert: false },
      { title: "vite", unseen: 5, alert: false },
    ],
  };
  const wide = { columns: 80, rows: 10 };
  const t = transcriptOf(range(3));

  it("en tête, hors des zones cliquables : les onglets se décalent d'autant", () => {
    const frame = renderFrame(model(t, { status: null, tabs }), wide);
    expect(frame.lines[frame.tabs?.row ?? -1]).to.equal(
      "⢎⢎⢎ [1 serveur]│ 2 vite ·5 │",
    );
    expect(frame.tabs?.spans).to.deep.equal([
      { start: 4, end: 15, index: 0 },
      { start: 16, end: 27, index: 1 },
    ]);
  });

  it("trop d’onglets : la fenêtre se resserre pour que la marque tienne — jamais plus large que la ligne", () => {
    const many = {
      active: 0,
      items: Array.from({ length: 9 }, (_, i) => ({
        title: `commande-${i}`,
        unseen: 0,
        alert: false,
      })),
    };
    // 70 colonnes : quatre onglets tiendraient sans la marque, trois avec.
    const size = { columns: 70, rows: 10 };
    const frame = renderFrame(model(t, { status: null, tabs: many }), size);
    const line = frame.lines[frame.tabs?.row ?? -1] ?? "";
    expect(line.startsWith("⢎⢎⢎ ")).to.equal(true);
    expect(visibleWidth(line)).to.be.at.most(size.columns - 1);
    // La ligne est coupée à la largeur : ce que la marque aurait poussé
    // dehors, c’est le compte des onglets cachés.
    expect(line.trimEnd().endsWith("+6 ›")).to.equal(true);
  });

  it("ASCII : trois parenthèses", () => {
    const frame = renderFrame(
      model(t, { status: null, tabs, charset: "ascii" }),
      wide,
    );
    expect(frame.lines[frame.tabs?.row ?? -1]?.startsWith("((( ")).to.equal(
      true,
    );
  });

  it("étroite (moins de 40 colonnes utiles), la ligne rend sa place aux onglets", () => {
    const frame = renderFrame(model(t, { status: null, tabs }), {
      columns: 40,
      rows: 10,
    });
    expect(frame.lines[frame.tabs?.row ?? -1]).to.equal(
      "[1 serveur]│ 2 vite ·5 │",
    );
  });

  it("en couleur, sous le voile : les trois arcs bleu, vert, bleu ciel, et le fond n'est pas remis à zéro", () => {
    const frame = renderFrame(
      model(t, {
        status: null,
        color: true,
        tabs,
        tabPalette: { bar: "48;2;48;48;48", active: "48;2;32;57;84" },
      }),
      wide,
    );
    const line = frame.lines[frame.tabs?.row ?? -1] ?? "";
    expect(
      line.startsWith(
        "\x1b[48;2;48;48;48m\x1b[34m⢎\x1b[32m⢎\x1b[36m⢎\x1b[39m \x1b[48;2;32;57;84m",
      ),
    ).to.equal(true);
    // Un seul `ESC[0m`, en fin de ligne : la marque ne coupe pas le voile.
    expect(line.indexOf("\x1b[0m")).to.equal(line.length - 4);
  });
});
