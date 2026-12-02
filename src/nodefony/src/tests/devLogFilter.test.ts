/**
 * Le filtre du journal du Deck (`service/dev/devLogFilter.ts`, #1059) : la
 * grammaire `&mot -mot /regex/`, la casse intelligente, et la vue filtrée
 * d'un historique réel qui suit ses arrivées, ses évictions et ses canaux.
 *
 * Les lignes viennent d'un vrai démarrage `/debug` du Deck (775 lignes),
 * rendues au format de la console.
 */
import { describe, expect, it } from "vitest";
import { visibleText } from "../runtime/textWidth";
import { DevHistory } from "../service/dev/devHistory";
import {
  FilteredTranscript,
  LOG_FILTER_MAX,
  type LogFilter,
  parseLogFilter,
} from "../service/dev/devLogFilter";

const JOURNAL = [
  "21:49:35.751 DEBUG   KERNEL             : \x1b[36m\x1b[44mEVENT KERNEL\x1b[49m\x1b[39m onPreStart",
  "21:49:36.914 DEBUG   MODULE test        : route + [ANY]      /nodefony/test/journal/error → @test/DefaultController.journalError",
  "21:49:36.917 DEBUG   MODULE test        : route + [GET]      /nodefony/test/fw/error/sync → @test/FrameworkController.errorSync",
  "21:49:36.934 INFO    MODULE studio      : studio UI delivery: vite — auto → vite (development + frontend service + sources)",
  "21:49:37.224 DEBUG   reverse-proxy      : mount /_vite/default/ (module)",
  "21:49:38.371 INFO    frontend           : vite [vue] ready on 127.0.0.1:5181",
  "21:49:38.402 ERROR   MODULE demo        : \x1b]8;;file:///app/demo.ts\x1b\\demo.ts\x1b]8;;\x1b\\ a planté au démarrage",
];

/** Le filtre lu, ou l'échec du test qui le nomme. */
function filterOf(source: string): LogFilter {
  const parsed = parseLogFilter(source);
  if (!parsed.ok) throw new Error(parsed.error);
  if (parsed.filter === null) throw new Error(`« ${source} » ne filtre rien`);
  return parsed.filter;
}

/** Les lignes du journal qui passent le filtre, par leur index. */
function kept(source: string): number[] {
  const filter = filterOf(source);
  return JOURNAL.flatMap((line, i) => (filter.test(line) ? [i] : []));
}

describe("visibleText — le texte que l'œil lit", () => {
  it("retire couleurs et balises d'hyperlien, garde le texte du lien", () => {
    expect(visibleText(JOURNAL[0] ?? "")).to.equal(
      "21:49:35.751 DEBUG   KERNEL             : EVENT KERNEL onPreStart",
    );
    expect(visibleText(JOURNAL[6] ?? "")).to.contain(
      ": demo.ts a planté au démarrage",
    );
  });

  it("rend la même chaîne quand il n'y a rien à retirer", () => {
    const plain = "aucune séquence ici";
    expect(visibleText(plain)).to.equal(plain);
  });

  it("un ESC tronqué en fin de ligne ne se lit pas", () => {
    expect(visibleText("a\x1b")).to.equal("a");
  });
});

describe("parseLogFilter — la grammaire (D1)", () => {
  it("un mot garde les lignes qui le contiennent", () => {
    expect(kept("vite")).to.deep.equal([3, 4, 5]);
  });

  it("plusieurs termes sont tous exigés", () => {
    expect(kept("vite ready")).to.deep.equal([5]);
  });

  it("-mot exclut : &-route retire les déclarations de routes", () => {
    expect(kept("-route")).to.deep.equal([0, 3, 4, 5, 6]);
    expect(kept("vite -mount")).to.deep.equal([3, 5]);
  });

  it("/motif/ est une expression régulière, blancs compris", () => {
    expect(kept("/ready on \\d+/")).to.deep.equal([5]);
    expect(kept("-/route \\+/")).to.deep.equal([0, 3, 4, 5, 6]);
  });

  it("un mot est littéral : ses méta-caractères ne sont pas une expression", () => {
    expect(kept("[vue]")).to.deep.equal([5]);
    expect(kept("127.0.0.1:5181")).to.deep.equal([5]);
  });

  it("le texte est comparé sans ses couleurs", () => {
    // `EVENT KERNEL` est coloré : le motif traverse la fin de couleur.
    expect(kept("/KERNEL onPreStart/")).to.deep.equal([0]);
  });

  it("& seul, ou des blancs, retire le filtre", () => {
    expect(parseLogFilter("")).to.deep.equal({ ok: true, filter: null });
    expect(parseLogFilter("   ")).to.deep.equal({ ok: true, filter: null });
  });

  it("une expression non fermée ou invalide est nommée, jamais avalée", () => {
    const open = parseLogFilter("/ready");
    expect(open.ok).to.equal(false);
    if (!open.ok) expect(open.error).to.contain("non fermée");
    const bad = parseLogFilter("/(/");
    expect(bad.ok).to.equal(false);
    if (!bad.ok) expect(bad.error).to.contain("expression invalide");
  });

  it("un filtre trop long est refusé", () => {
    const parsed = parseLogFilter("x".repeat(LOG_FILTER_MAX + 1));
    expect(parsed.ok).to.equal(false);
  });

  it("garde le texte tapé pour l'onglet", () => {
    expect(filterOf("  vite -mount ").source).to.equal("vite -mount");
  });
});

describe("parseLogFilter — la casse intelligente (D2)", () => {
  it("en minuscules, &error attrape aussi les routes /…/error", () => {
    expect(kept("error")).to.deep.equal([1, 2, 6]);
  });

  it("une majuscule rend la casse exacte : &ERROR vise le niveau", () => {
    expect(kept("ERROR")).to.deep.equal([6]);
  });

  it("un échappement (\\d, \\S) ne compte pas pour une majuscule", () => {
    expect(kept("/VUE\\S/")).to.deep.equal([]);
    expect(kept("/vue\\S/")).to.deep.equal([5]);
  });
});

/** Un historique où chaque ligne du journal tombe dans `server`. */
function historyOf(lines: readonly string[], maxEntries?: number): DevHistory {
  const history = new DevHistory(
    maxEntries === undefined ? {} : { channel: { maxEntries } },
  );
  for (const line of lines) history.ingest("server", "out", `${line}\n`);
  return history;
}

/** Les textes visibles lus à travers la vue filtrée, du plus ancien au plus récent. */
function texts(view: FilteredTranscript): string[] {
  const out: string[] = [];
  for (let i = 0; i < view.length; i++) {
    out.push(visibleText(view.at(i)?.text ?? "?"));
  }
  return out;
}

describe("FilteredTranscript — l'historique vu à travers le filtre", () => {
  it("ne montre que les lignes retenues, compte sur le total", () => {
    const history = historyOf(JOURNAL);
    const view = new FilteredTranscript(
      history.merge((c) => c === "server"),
      filterOf("vite"),
    );
    expect(view.length).to.equal(3);
    expect(view.total).to.equal(JOURNAL.length);
    expect(texts(view)[2]).to.contain("vite [vue] ready");
    expect(view.at(-1)?.text).to.contain("vite [vue] ready");
    expect(view.at(3)).to.equal(undefined);
  });

  it("indexOf et countAfter parlent en positions FILTRÉES", () => {
    const history = historyOf(JOURNAL);
    const source = history.merge((c) => c === "server");
    const view = new FilteredTranscript(source, filterOf("vite"));
    const studio = view.at(0);
    const first = source.at(0);
    expect(studio).to.not.equal(undefined);
    if (studio === undefined || first === undefined) return;
    expect(view.indexOf(studio.seq)).to.equal(0);
    expect(view.indexOf(first.seq)).to.equal(-1); // non retenue
    expect(view.countAfter(studio.seq)).to.equal(2);
    expect(view.lastSeq).to.equal(view.at(-1)?.seq);
  });

  it("une ligne arrivée après coup est filtrée à la lecture suivante", () => {
    const history = historyOf(JOURNAL);
    const view = new FilteredTranscript(
      history.merge((c) => c === "server"),
      filterOf("vite"),
    );
    expect(view.length).to.equal(3);
    history.ingest("server", "out", "vite [angular] ready on 127.0.0.1:5177\n");
    history.ingest("server", "out", "rien à voir\n");
    expect(view.length).to.equal(4);
    expect(texts(view)[3]).to.contain("[angular]");
  });

  it("oublie une ligne évincée de l'anneau", () => {
    const history = historyOf(JOURNAL, JOURNAL.length);
    const view = new FilteredTranscript(
      history.merge((c) => c === "server"),
      filterOf("vite"),
    );
    expect(view.length).to.equal(3);
    // Quatre lignes neuves poussent dehors les quatre plus anciennes, dont
    // la ligne `studio … vite`.
    for (let i = 0; i < 4; i++) history.ingest("server", "out", `neuve ${i}\n`);
    expect(view.length).to.equal(2);
    expect(texts(view)[0]).to.contain("mount /_vite/default/");
  });

  it("refiltre tout quand un canal rejoint l'onglet avec son passé", () => {
    const history = new DevHistory();
    history.ingest("vite:default", "out", "vite: page reload\n");
    history.ingest("server", "out", "vite [vue] ready\n");
    let joined = false;
    const source = history.merge(
      (c) => c === "server" || (joined && c === "vite:default"),
    );
    const view = new FilteredTranscript(source, filterOf("vite"));
    expect(view.length).to.equal(1);
    joined = true;
    source.refresh();
    expect(texts(view)).to.deep.equal([
      "vite: page reload",
      "vite [vue] ready",
    ]);
  });

  it("un historique vidé vide la vue", () => {
    const history = historyOf(JOURNAL);
    const view = new FilteredTranscript(
      history.merge((c) => c === "server"),
      filterOf("vite"),
    );
    expect(view.length).to.equal(3);
    history.clear();
    expect(view.length).to.equal(0);
    history.ingest("server", "out", "vite revenu\n");
    expect(texts(view)).to.deep.equal(["vite revenu"]);
  });

  it("au-delà de la table initiale, la table grandit sans rien perdre", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `vite ${i}`);
    const view = new FilteredTranscript(
      historyOf(lines).merge((c) => c === "server"),
      filterOf("vite"),
    );
    expect(view.length).to.equal(300);
    expect(visibleText(view.at(299)?.text ?? "")).to.equal("vite 299");
  });
});
