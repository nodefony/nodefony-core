/**
 * Gate — où macOS tourne dans la CI (#1048, #1204).
 *
 * GitHub manque de machines macOS arm64 : un job macOS peut attendre plus d'une
 * heure, puis être abandonné sans avoir tourné. Le run est alors marqué en
 * échec — ce qui envoie un courriel d'échec à l'auteur — avant que la relance
 * automatique (#1050) ne le rejoue. Relevé du 8 au 10 déc. : 15 des 34 runs
 * lancés par une fusion dans `dev` relancés pour cette seule raison, 64
 * relances effectives le 9 déc.
 *
 * Règle, décidée par l'auteur :
 * - la matrice macOS COMPLÈTE tourne la nuit (`schedule`), au lancement manuel,
 *   sur une poussée `release/**` et sur le commit d'estampille
 *   (`chore(release): <version>`) poussé sur `dev` — donc toujours avant une
 *   publication, que la garde `attendre-ci.mjs` juge sur CE commit ;
 * - une fusion ordinaire dans `dev` et une PR ne lancent PAS macOS, sauf les
 *   jobs de `KEEP_MACOS_ON_PR`, gardés sur une PR pour voir tôt un défaut propre
 *   à macOS.
 *
 * Les expressions sont recopiées dans chaque matrice — GitHub n'offre aucune
 * variable partagée entre matrices de workflows différents. Ce test empêche les
 * copies de diverger, et ÉVALUE chaque expression sur les événements réels.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WORKFLOWS = path.join(
  import.meta.dirname,
  "..",
  "..",
  ".github",
  "workflows",
);

/** Quand la matrice macOS complète tourne : nuit, manuel, publication. */
const MACOS_RUNS =
  "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || " +
  "startsWith(github.ref, 'refs/heads/release/') || " +
  "startsWith(github.event.head_commit.message, 'chore(release):')";
const WITH_MACOS = `'["ubuntu-latest","macos-latest","windows-latest"]'`;
const WITHOUT_MACOS = `'["ubuntu-latest","windows-latest"]'`;

/** L'expression de toute matrice macOS — la seule forme admise hors exception. */
export const MACOS_SCHEDULED = `\${{ fromJSON((${MACOS_RUNS}) && ${WITH_MACOS} || ${WITHOUT_MACOS}) }}`;

/** L'expression des jobs de `KEEP_MACOS_ON_PR` : la même, plus les PR. */
export const MACOS_KEPT_ON_PR = `\${{ fromJSON((github.event_name == 'pull_request' || ${MACOS_RUNS}) && ${WITH_MACOS} || ${WITHOUT_MACOS}) }}`;

/** Jobs qui gardent macOS sur une PR : le minimum pour voir un défaut propre à macOS. */
const KEEP_MACOS_ON_PR = new Set([
  "node.js.yml#test-unit",
  "node.js.yml#test-integration",
]);

/** Workflows qui portent une matrice macOS : chacun doit avoir sa passe de nuit. */
const NIGHTLY = [
  "node.js.yml",
  "memory.yml",
  "scaffold.yml",
  "e2e-autonomes.yml",
];

/**
 * Évalue une expression de matrice pour un événement — le sous-ensemble du
 * langage d'expressions de GitHub que ces deux expressions emploient : `==`,
 * `&&`, `||` (mêmes sémantiques qu'en JavaScript, opérande rendu), chaînes entre
 * apostrophes, `startsWith` (insensible à la casse chez GitHub) et `fromJSON`.
 * Une propriété absente vaut `null`, et `startsWith(null, …)` rend faux.
 *
 * @param {string} expression - l'expression `${{ … }}` telle qu'écrite
 * @param {{ event_name: string, ref: string, event: object }} github - le contexte
 * @returns {string[]} les systèmes de la matrice
 */
export function evaluateMatrix(expression, github) {
  const body = /^\$\{\{ (.*) \}\}$/.exec(expression)?.[1];
  if (body === undefined)
    throw new Error(`expression illisible : ${expression}`);
  const tokens = body.match(/'[^']*'|==|&&|\|\||[(),]|[A-Za-z_][\w.]*/g) ?? [];
  let at = 0;
  const take = (expected) => {
    const token = tokens[at++];
    if (expected !== undefined && token !== expected) {
      throw new Error(`attendu ${expected}, lu ${token} dans ${body}`);
    }
    return token;
  };
  const primary = () => {
    const token = take();
    if (token.startsWith("'")) return token.slice(1, -1);
    if (token === "(") {
      const value = or();
      take(")");
      return value;
    }
    if (token === "fromJSON" || token === "startsWith") {
      take("(");
      const first = or();
      if (token === "fromJSON") {
        take(")");
        return JSON.parse(first);
      }
      take(",");
      const prefix = or();
      take(")");
      return (
        typeof first === "string" &&
        first.toLowerCase().startsWith(prefix.toLowerCase())
      );
    }
    // Chemin de contexte : une propriété absente vaut `null`, comme chez GitHub.
    return token
      .split(".")
      .slice(1)
      .reduce(
        (value, key) => (value == null ? null : (value[key] ?? null)),
        github,
      );
  };
  const equality = () => {
    let value = primary();
    while (tokens[at] === "==") {
      take();
      value = value === primary();
    }
    return value;
  };
  const and = () => {
    let value = equality();
    while (tokens[at] === "&&") {
      take();
      const right = equality();
      value = value ? right : value;
    }
    return value;
  };
  const or = () => {
    let value = and();
    while (tokens[at] === "||") {
      take();
      const right = and();
      value = value ? value : right;
    }
    return value;
  };
  const result = or();
  if (at !== tokens.length) throw new Error(`reste illisible dans ${body}`);
  return result;
}

/**
 * Chaque mention de macOS dans un `os:` ou un `runs-on:`, rattachée à son job.
 *
 * @param {string} file - nom du workflow
 * @param {string} text - son contenu
 */
export function macosMentions(file, text) {
  const mentions = [];
  let job = null;
  let inJobs = false;
  text.split(/\r?\n/).forEach((line, index) => {
    if (/^jobs:\s*$/.test(line)) inJobs = true;
    const jobHead = inJobs ? /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line) : null;
    if (jobHead) job = jobHead[1];
    const key = /^\s*(?:-\s*)?(os|runs-on):\s*(.*)$/.exec(line);
    if (key?.[2].includes("macos")) {
      mentions.push({ file, job, line: index + 1, value: key[2].trim() });
    }
  });
  return mentions;
}

const files = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name));
const texts = new Map(
  files.map((name) => [name, readFileSync(path.join(WORKFLOWS, name), "utf8")]),
);
const mentions = files.flatMap((name) => macosMentions(name, texts.get(name)));

const WITH = ["ubuntu-latest", "macos-latest", "windows-latest"];
const WITHOUT = ["ubuntu-latest", "windows-latest"];
const push = (ref, message) => ({
  event_name: "push",
  ref,
  event: { head_commit: { message } },
});
const EVENTS = {
  "PR vers dev": {
    event_name: "pull_request",
    ref: "refs/pull/12/merge",
    event: {},
  },
  "fusion ordinaire dans dev": push(
    "refs/heads/dev",
    "fix(http): borner la diffusion (#1199)",
  ),
  "estampille poussée sur dev": push(
    "refs/heads/dev",
    "chore(release): 10.1.0",
  ),
  "poussée sur release/10.0.x": push(
    "refs/heads/release/10.0.x",
    "fix(cli): x (#1)",
  ),
  "passe de nuit": { event_name: "schedule", ref: "refs/heads/dev", event: {} },
  "lancement manuel": {
    event_name: "workflow_dispatch",
    ref: "refs/heads/dev",
    event: {},
  },
};

describe("où macOS tourne dans la CI (#1048, #1204)", () => {
  it("le gate voit bien des mentions de macOS (sinon il est vert pour rien)", () => {
    expect(mentions.length).toBeGreaterThan(5);
  });

  it("toute matrice macOS porte l'expression canonique de SON statut", () => {
    const offenders = mentions
      .filter((m) => {
        const expected = KEEP_MACOS_ON_PR.has(`${m.file}#${m.job}`)
          ? MACOS_KEPT_ON_PR
          : MACOS_SCHEDULED;
        return m.value !== expected;
      })
      .map((m) => `${m.file}:${m.line} (job ${m.job}) : ${m.value}`);
    expect(offenders).toEqual([]);
  });

  it("les jobs gardés sur une PR nomment toujours macOS", () => {
    const kept = new Set(mentions.map((m) => `${m.file}#${m.job}`));
    for (const job of KEEP_MACOS_ON_PR) expect(kept, job).toContain(job);
  });

  it.each(Object.entries(EVENTS))("matrice ordinaire — %s", (name, github) => {
    const expected = ["PR vers dev", "fusion ordinaire dans dev"].includes(name)
      ? WITHOUT
      : WITH;
    expect(evaluateMatrix(MACOS_SCHEDULED, github)).toEqual(expected);
  });

  it.each(Object.entries(EVENTS))(
    "job gardé sur une PR — %s",
    (name, github) => {
      const expected = name === "fusion ordinaire dans dev" ? WITHOUT : WITH;
      expect(evaluateMatrix(MACOS_KEPT_ON_PR, github)).toEqual(expected);
    },
  );

  it("chaque workflow à matrice macOS a sa passe de nuit", () => {
    const withMacos = new Set(mentions.map((m) => m.file));
    expect([...withMacos].sort()).toEqual([...NIGHTLY].sort());
    for (const file of NIGHTLY) {
      expect(texts.get(file), file).toMatch(
        /^ {2}schedule:\n {4}- cron: "[^"]+"$/m,
      );
    }
  });

  it("la lecture rattache chaque mention à son job", () => {
    const sample = [
      "jobs:",
      "  build:",
      "    strategy:",
      "      matrix:",
      "        os: [macos-latest]",
      "  other:",
      "    runs-on: macos-14",
    ].join("\n");
    expect(
      macosMentions("x.yml", sample).map((m) => `${m.job}:${m.line}`),
    ).toEqual(["build:5", "other:7"]);
  });
});
