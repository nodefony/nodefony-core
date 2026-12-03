import { afterAll, assert, describe, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { version } from "../../package.json";
import {
  contributionFingerprint,
  createAppContributionContext,
  PROPOSED_SUFFIX,
} from "../cli/contributions";
import {
  APP_OXLINTRC_PATH,
  appUsesOxlint,
  contribute,
} from "../cli/scaffold/contribute";
import { renderAppOxlintrc, runScaffold } from "../cli/scaffold/engine";

/**
 * #885 — la grille de lint d'une application (`.oxlintrc.json`) est une COPIE
 * SUIVIE du paquet `nodefony`, comme son `Dockerfile` : `scaffold:sync
 * --update` (donc `nodefony upgrade`) la remplace tant que l'application n'y a
 * pas touché, et pose la nouvelle livraison À CÔTÉ d'une copie retouchée.
 * Motif : `"consistent-return": "off"`, relâché dans le gabarit, n'avait jamais
 * atteint une application montée de version.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nf-oxlintrc-"));
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

let generated = 0;
const generate = (preset = "complete", frontend = "none"): string => {
  generated += 1;
  const dest = path.join(tmp, `${preset}-${frontend}-${String(generated)}`);
  runScaffold(
    {
      type: "app",
      answers: { name: "lint-app", preset, frontend, database: "sqlite" },
      dir: dest,
      force: false,
    },
    version,
  );
  return dest;
};

const grid = (app: string): string =>
  fs.readFileSync(path.join(app, APP_OXLINTRC_PATH), "utf8");

const readText = (app: string, relative: string): string | null => {
  try {
    return fs.readFileSync(path.join(app, relative), "utf8");
  } catch {
    return null;
  }
};

describe(".oxlintrc.json d'application — une règle de rendu", () => {
  for (const [preset, frontend] of [
    ["complete", "none"],
    ["minimal", "none"],
    ["complete", "react"],
    ["minimal", "angular"],
  ] as const) {
    it(`${preset} / ${frontend} : create app et la contribution rendent le MÊME fichier`, () => {
      const app = generate(preset, frontend);
      assert.equal(grid(app), renderAppOxlintrc());
      // Identique à la livraison : adoptée au registre, jamais réécrite.
      const run = createAppContributionContext(app);
      contribute(run.context);
      assert.notInclude(run.written, APP_OXLINTRC_PATH);
      assert.notInclude(run.modified, APP_OXLINTRC_PATH);
      assert.include(run.kept, APP_OXLINTRC_PATH);
      assert.equal(
        run.files[APP_OXLINTRC_PATH],
        contributionFingerprint(grid(app)),
      );
    });
  }
});

describe(".oxlintrc.json d'application — copie suivie", () => {
  const OLD = '{ "rules": { "consistent-return": "error" } }\n';

  it("une copie INTACTE d'une livraison précédente est remplacée par --update", () => {
    const app = generate();
    fs.writeFileSync(path.join(app, APP_OXLINTRC_PATH), OLD);
    const run = createAppContributionContext(app, {
      update: true,
      recorded: { [APP_OXLINTRC_PATH]: contributionFingerprint(OLD) },
    });
    contribute(run.context);
    assert.include(run.updated, APP_OXLINTRC_PATH);
    assert.equal(grid(app), renderAppOxlintrc());
  });

  it("une copie posée AVANT le registre (application existante) est gardée, la livraison posée à côté", () => {
    // Le cas vécu : aucune empreinte inscrite, une grille d'une version
    // antérieure. Elle n'est pas écrasée — l'application a pu la retoucher.
    const app = generate();
    fs.writeFileSync(path.join(app, APP_OXLINTRC_PATH), OLD);
    const run = createAppContributionContext(app, { update: true });
    contribute(run.context);
    assert.include(run.modified, APP_OXLINTRC_PATH);
    assert.notInclude(run.updated, APP_OXLINTRC_PATH);
    assert.equal(grid(app), OLD);
    assert.include(run.proposed, APP_OXLINTRC_PATH);
    assert.equal(
      readText(app, `${APP_OXLINTRC_PATH}${PROPOSED_SUFFIX}`),
      renderAppOxlintrc(),
    );
    assert.notProperty(run.files, `${APP_OXLINTRC_PATH}${PROPOSED_SUFFIX}`);
  });

  it("une application qui ne déclare pas oxlint ne reçoit pas la grille", () => {
    const app = generate();
    fs.rmSync(path.join(app, APP_OXLINTRC_PATH));
    const manifestPath = path.join(app, "package.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      devDependencies?: Record<string, string>;
    };
    delete manifest.devDependencies?.["oxlint"];
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const run = createAppContributionContext(app, { update: true });
    contribute(run.context);
    assert.notInclude(run.written, APP_OXLINTRC_PATH);
    assert.isFalse(fs.existsSync(path.join(app, APP_OXLINTRC_PATH)));
  });

  it("oxlint se constate dans le manifeste, jamais supposé", () => {
    const read =
      (text: string | null) =>
      (relative: string): string | null =>
        relative === "package.json" ? text : null;
    assert.isTrue(
      appUsesOxlint({
        read: read('{"devDependencies":{"oxlint":"^1.0.0"}}'),
      }),
    );
    assert.isTrue(
      appUsesOxlint({ read: read('{"dependencies":{"oxlint":"^1.0.0"}}') }),
    );
    assert.isFalse(appUsesOxlint({ read: read('{"devDependencies":{}}') }));
    assert.isFalse(appUsesOxlint({ read: read("pas du JSON") }));
    assert.isFalse(appUsesOxlint({ read: read(null) }));
  });
});
