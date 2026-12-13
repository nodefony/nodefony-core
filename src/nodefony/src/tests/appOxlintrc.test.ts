import { afterAll, assert, describe, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { version } from "../../package.json";
import semver from "semver";
import {
  contributionFingerprint,
  createAppContributionContext,
  describeHeldContribution,
  PROPOSED_SUFFIX,
  renderScaffoldSync,
} from "../cli/contributions";
import {
  APP_OXLINTRC_PATH,
  appUsesOxlint,
  contribute,
} from "../cli/scaffold/contribute";
import { renderAppOxlintrc, runScaffold } from "../cli/scaffold/engine";
import { versionOf } from "../cli/scaffold/versions";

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

  describe("🔴 oxlint installé sous le plancher de la grille (#1282)", () => {
    // Le cas vécu : une application restée en oxlint 1.94 recevait une grille
    // citant des règles de 1.95 — « Rule … not found », lint mort, CI rouge.
    const floor = semver.minVersion(versionOf("oxlint"))?.version ?? "";
    const installOxlint = (app: string, v: string): void => {
      const dir = path.join(app, "node_modules", "oxlint");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "oxlint", version: v }),
      );
    };
    const declareOxlint = (app: string, range: string): void => {
      const file = path.join(app, "package.json");
      const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as {
        devDependencies: Record<string, string>;
      };
      manifest.devDependencies["oxlint"] = range;
      fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
    };
    const intactOld = (oxlint: string | null, declared?: string) => {
      const app = generate();
      fs.writeFileSync(path.join(app, APP_OXLINTRC_PATH), OLD);
      if (oxlint !== null) installOxlint(app, oxlint);
      if (declared !== undefined) declareOxlint(app, declared);
      const run = createAppContributionContext(app, {
        update: true,
        recorded: { [APP_OXLINTRC_PATH]: contributionFingerprint(OLD) },
      });
      contribute(run.context);
      return { app, run };
    };

    it("1.94 installé ET déclaré : la copie intacte reste, la livraison va à côté, upgrade --to relèvera", () => {
      const { app, run } = intactOld("1.94.0", "^1.94.0");
      assert.equal(grid(app), OLD, "la grille lisible par 1.94 reste");
      assert.notInclude(run.updated, APP_OXLINTRC_PATH);
      assert.include(run.kept, APP_OXLINTRC_PATH);
      assert.deepEqual(run.held, [
        {
          file: APP_OXLINTRC_PATH,
          package: "oxlint",
          installed: "1.94.0",
          minVersion: floor,
          raisedByUpgrade: true,
        },
      ]);
      assert.equal(
        readText(app, `${APP_OXLINTRC_PATH}${PROPOSED_SUFFIX}`),
        renderAppOxlintrc(),
      );
      assert.equal(
        run.files[APP_OXLINTRC_PATH],
        contributionFingerprint(OLD),
        "le registre garde la livraison précédente : la copie reste rafraîchissable",
      );
    });

    it("plage déjà au plancher, installation en retard : retenue, et le geste est de réinstaller", () => {
      // `upgrade --to` à version égale n'installe rien quand aucune plage ne
      // bouge : le nommer ferait tourner l'utilisateur en rond.
      const { app, run } = intactOld("1.94.0");
      assert.equal(grid(app), OLD);
      const [held] = run.held;
      if (held === undefined) throw new Error("copie retenue attendue");
      assert.isFalse(held.raisedByUpgrade);
      assert.include(
        describeHeldContribution(held, false),
        "réinstaller les dépendances",
      );
    });

    it("au plancher installé : la grille est remplacée", () => {
      const { app, run } = intactOld(floor);
      assert.include(run.updated, APP_OXLINTRC_PATH);
      assert.deepEqual(run.held, []);
      assert.equal(grid(app), renderAppOxlintrc());
    });

    it("version non constatée (oxlint absent de node_modules) : rien ne retient la grille", () => {
      const { app, run } = intactOld(null);
      assert.include(run.updated, APP_OXLINTRC_PATH);
      assert.deepEqual(run.held, []);
      assert.equal(grid(app), renderAppOxlintrc());
    });

    it("grille absente et 1.94 installé : rien n'est posé à sa place, la livraison va à côté", () => {
      const app = generate();
      fs.rmSync(path.join(app, APP_OXLINTRC_PATH));
      installOxlint(app, "1.94.0");
      const run = createAppContributionContext(app, { update: true });
      contribute(run.context);
      assert.notInclude(run.written, APP_OXLINTRC_PATH);
      assert.isNull(readText(app, APP_OXLINTRC_PATH));
      assert.equal(run.held.length, 1);
      assert.notProperty(run.files, APP_OXLINTRC_PATH);
    });

    it("le rendu dit la raison et le geste ; la montée reste en attente", () => {
      const held = {
        file: APP_OXLINTRC_PATH,
        package: "oxlint",
        installed: "1.94.0",
        minVersion: floor,
        raisedByUpgrade: true,
      };
      const line = describeHeldContribution(held, false);
      assert.include(
        line,
        `oxlint 1.94.0 installé, la livraison exige ${floor}`,
      );
      assert.include(line, `${APP_OXLINTRC_PATH}${PROPOSED_SUFFIX}`);
      assert.include(line, `nodefony upgrade --to ${version}`);
      const sync = renderScaffoldSync(
        [
          {
            packageName: "nodefony",
            written: [],
            kept: [APP_OXLINTRC_PATH],
            updated: [],
            outdated: [],
            modified: [],
            proposed: [],
            held: [held],
            error: null,
          },
        ],
        { dryRun: false, update: true },
      );
      assert.include(sync, line);
      assert.notInclude(
        sync,
        "déjà là",
        "la copie retenue n'est pas comptée à jour",
      );
    });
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
