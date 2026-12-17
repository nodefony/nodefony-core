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
  APP_LINT_BASE_PATH,
  APP_OXLINTRC_PATH,
  appUsesOxlint,
  contribute,
} from "../cli/scaffold/contribute";
import {
  renderAppLintBase,
  renderAppOxlintrc,
  runScaffold,
} from "../cli/scaffold/engine";
import { versionOf } from "../cli/scaffold/versions";
import { parseJsoncObject } from "../cli/jsonc";

/**
 * La grille de lint d'une application est DÉCOUPÉE (#1283) :
 *
 * - `nodefony.oxlintrc.json` — la grille LIVRÉE, copie suivie du paquet
 *   `nodefony` que `scaffold:sync --update` (donc `nodefony upgrade`) remplace
 *   tant que l'application n'y a pas touché (#885) ;
 * - `.oxlintrc.json` — la grille de l'APPLICATION, une semence qui étend la
 *   première et porte ses exclusions.
 *
 * Motif : la grille livrée d'un seul tenant n'avait aucune place pour une
 * exclusion propre à l'application (colle Emscripten). Une ligne ajoutée en
 * faisait une copie retouchée, que plus aucune montée ne rafraîchissait.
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

const readText = (app: string, relative: string): string | null => {
  try {
    return fs.readFileSync(path.join(app, relative), "utf8");
  } catch {
    return null;
  }
};
const put = (app: string, relative: string, text: string): void => {
  fs.writeFileSync(path.join(app, relative), text);
};

/** Une grille entière d'AVANT le découpage : n'étend rien. */
const LEGACY = '{ "rules": { "consistent-return": "error" } }\n';
/** Une livraison précédente de la grille du framework. */
const OLD_BASE = '{ "rules": { "consistent-return": "warn" } }\n';

describe("grille de lint d'application — une règle de rendu", () => {
  for (const [preset, frontend] of [
    ["complete", "none"],
    ["minimal", "none"],
    ["complete", "react"],
    ["minimal", "angular"],
  ] as const) {
    it(`${preset} / ${frontend} : create app et la contribution rendent les MÊMES fichiers`, () => {
      const app = generate(preset, frontend);
      assert.equal(readText(app, APP_LINT_BASE_PATH), renderAppLintBase());
      assert.equal(readText(app, APP_OXLINTRC_PATH), renderAppOxlintrc());
      const run = createAppContributionContext(app);
      contribute(run.context);
      assert.deepEqual(run.written, []);
      assert.deepEqual(run.modified, []);
      assert.include(run.kept, APP_LINT_BASE_PATH);
      assert.include(run.kept, APP_OXLINTRC_PATH);
      // La grille livrée est adoptée au registre ; celle de l'application,
      // semence, n'y entre pas.
      assert.equal(
        run.files[APP_LINT_BASE_PATH],
        contributionFingerprint(renderAppLintBase()),
      );
      assert.notProperty(run.files, APP_OXLINTRC_PATH);
    });
  }

  it("la grille de l'application étend la grille livrée, la reprise ajoute après celles du framework", () => {
    const seed = renderAppOxlintrc(["src/wasm/**"]);
    assert.include(seed, '"extends": ["./nodefony.oxlintrc.json"]');
    assert.match(seed, /"\*\*\/\*_pb\.ts",\n {4}"src\/wasm\/\*\*"\n {2}\]/u);
    assert.notInclude(renderAppLintBase(), '"ignorePatterns"');
    assert.notInclude(renderAppLintBase(), '"env"');
  });
});

describe("nodefony.oxlintrc.json — copie suivie", () => {
  it("une copie INTACTE d'une livraison précédente est remplacée par --update", () => {
    const app = generate();
    put(app, APP_LINT_BASE_PATH, OLD_BASE);
    const run = createAppContributionContext(app, {
      update: true,
      recorded: { [APP_LINT_BASE_PATH]: contributionFingerprint(OLD_BASE) },
    });
    contribute(run.context);
    assert.include(run.updated, APP_LINT_BASE_PATH);
    assert.equal(readText(app, APP_LINT_BASE_PATH), renderAppLintBase());
  });

  it("⭐ une exclusion AJOUTÉE par l'application ne bloque plus le rafraîchissement", () => {
    // Le critère du ticket : la retouche vit dans `.oxlintrc.json`, la grille
    // livrée reste intacte, donc remplaçable.
    const app = generate();
    const own = renderAppOxlintrc(["src/wasm/**"]);
    put(app, APP_OXLINTRC_PATH, own);
    put(app, APP_LINT_BASE_PATH, OLD_BASE);
    const run = createAppContributionContext(app, {
      update: true,
      recorded: { [APP_LINT_BASE_PATH]: contributionFingerprint(OLD_BASE) },
    });
    contribute(run.context);
    assert.include(run.updated, APP_LINT_BASE_PATH);
    assert.equal(readText(app, APP_LINT_BASE_PATH), renderAppLintBase());
    assert.equal(readText(app, APP_OXLINTRC_PATH), own, "jamais réécrite");
    assert.notInclude(run.modified, APP_OXLINTRC_PATH);
    assert.notInclude(run.proposed, APP_OXLINTRC_PATH);
  });

  it("une grille de l'application illisible n'est jamais touchée", () => {
    const app = generate();
    put(app, APP_OXLINTRC_PATH, "{ pas du JSON");
    const run = createAppContributionContext(app, { update: true });
    contribute(run.context);
    assert.equal(readText(app, APP_OXLINTRC_PATH), "{ pas du JSON");
    assert.notInclude(run.proposed, APP_OXLINTRC_PATH);
    assert.notInclude(run.modified, APP_OXLINTRC_PATH);
  });
});

describe("migration d'une grille d'avant le découpage", () => {
  const legacyApp = (text = LEGACY): string => {
    const app = generate();
    fs.rmSync(path.join(app, APP_LINT_BASE_PATH));
    put(app, APP_OXLINTRC_PATH, text);
    return app;
  };

  it("intacte (inscrite au registre) : --update pose la grille livrée et remplace l'ancienne par la semence", () => {
    const app = legacyApp();
    const run = createAppContributionContext(app, {
      update: true,
      recorded: { [APP_OXLINTRC_PATH]: contributionFingerprint(LEGACY) },
    });
    contribute(run.context);
    assert.include(run.written, APP_LINT_BASE_PATH);
    assert.include(run.updated, APP_OXLINTRC_PATH);
    assert.equal(readText(app, APP_OXLINTRC_PATH), renderAppOxlintrc());
    assert.notProperty(
      run.files,
      APP_OXLINTRC_PATH,
      "elle quitte le registre : elle est désormais à l'application",
    );
  });

  it("intacte, sans --update : signalée en retard, l'empreinte reste inscrite", () => {
    const app = legacyApp();
    const run = createAppContributionContext(app, {
      recorded: { [APP_OXLINTRC_PATH]: contributionFingerprint(LEGACY) },
    });
    contribute(run.context);
    assert.include(run.outdated, APP_OXLINTRC_PATH);
    assert.equal(readText(app, APP_OXLINTRC_PATH), LEGACY);
    assert.equal(run.files[APP_OXLINTRC_PATH], contributionFingerprint(LEGACY));
  });

  it("⭐ retouchée ou d'avant le registre : gardée, la semence posée à côté AVEC ses exclusions", () => {
    // Le cas vécu (app du Pi, application 10.0) : une exclusion ajoutée à la
    // grille entière. Elle passe dans la proposition sans rien recopier.
    const own = JSON.stringify(
      {
        ignorePatterns: ["node_modules/**", "**/*_pb.ts", "src/wasm/**"],
        rules: {},
      },
      null,
      2,
    );
    const app = legacyApp(own);
    const run = createAppContributionContext(app, { update: true });
    contribute(run.context);
    assert.include(run.written, APP_LINT_BASE_PATH);
    assert.equal(readText(app, APP_OXLINTRC_PATH), own, "jamais écrasée");
    assert.include(run.modified, APP_OXLINTRC_PATH);
    assert.include(run.proposed, APP_OXLINTRC_PATH);
    assert.equal(
      readText(app, `${APP_OXLINTRC_PATH}${PROPOSED_SUFFIX}`),
      renderAppOxlintrc(["src/wasm/**"]),
    );
  });

  it("⭐ le commentaire qui accompagne une exclusion de l'application passe dans la semence (#1312)", () => {
    // Le cas vécu (app du Pi) : la reprise gardait le motif, pas son explication.
    const own = [
      "{",
      '  "ignorePatterns": [',
      '    "node_modules/**",',
      '    "**/*_pb.ts",',
      "    // Colle JavaScript générée par Emscripten (`build.sh`) :",
      "    // elle ne s'édite jamais.",
      '    "frontend/wasm/*/h264play*.mjs",',
      '    "src/generated/**", // en fin de ligne',
      '    "src/bare/**"',
      "  ],",
      '  "rules": {}',
      "}",
      "",
    ].join("\n");
    const app = legacyApp(own);
    const run = createAppContributionContext(app, { update: true });
    contribute(run.context);
    const seed = readText(app, `${APP_OXLINTRC_PATH}${PROPOSED_SUFFIX}`) ?? "";
    assert.include(
      seed,
      "    // Colle JavaScript générée par Emscripten (`build.sh`) :\n" +
        "    // elle ne s'édite jamais.\n" +
        '    "frontend/wasm/*/h264play*.mjs"',
    );
    assert.include(seed, '    // en fin de ligne\n    "src/generated/**"');
    assert.include(seed, ',\n    "src/bare/**"\n');
    const patterns = parseJsoncObject(seed)?.ignorePatterns;
    assert.includeMembers(Array.isArray(patterns) ? patterns : [], [
      "frontend/wasm/*/h264play*.mjs",
      "src/generated/**",
      "src/bare/**",
    ]);
  });

  it("une grille qui étend déjà la grille livrée quitte le registre sans être touchée", () => {
    const app = generate();
    const own = renderAppOxlintrc(["vendor/**"]);
    put(app, APP_OXLINTRC_PATH, own);
    const run = createAppContributionContext(app, {
      update: true,
      recorded: { [APP_OXLINTRC_PATH]: contributionFingerprint(LEGACY) },
    });
    contribute(run.context);
    assert.equal(readText(app, APP_OXLINTRC_PATH), own);
    assert.notProperty(run.files, APP_OXLINTRC_PATH);
    assert.notInclude(run.proposed, APP_OXLINTRC_PATH);
  });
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
  /** Une application d'avant le découpage, grille intacte et inscrite. */
  const intactLegacy = (oxlint: string | null, declared?: string) => {
    const app = generate();
    fs.rmSync(path.join(app, APP_LINT_BASE_PATH));
    put(app, APP_OXLINTRC_PATH, LEGACY);
    if (oxlint !== null) installOxlint(app, oxlint);
    if (declared !== undefined) declareOxlint(app, declared);
    const run = createAppContributionContext(app, {
      update: true,
      recorded: { [APP_OXLINTRC_PATH]: contributionFingerprint(LEGACY) },
    });
    contribute(run.context);
    return { app, run };
  };

  it("1.94 installé ET déclaré : rien ne bouge, la grille livrée va à côté, upgrade --tooling relèvera", () => {
    const { app, run } = intactLegacy("1.94.0", "^1.94.0");
    assert.equal(
      readText(app, APP_OXLINTRC_PATH),
      LEGACY,
      "la grille lisible par 1.94 reste",
    );
    assert.isNull(readText(app, APP_LINT_BASE_PATH));
    assert.notInclude(run.updated, APP_OXLINTRC_PATH);
    assert.deepEqual(run.held, [
      {
        file: APP_LINT_BASE_PATH,
        package: "oxlint",
        installed: "1.94.0",
        minVersion: floor,
        raisedByUpgrade: true,
      },
    ]);
    assert.equal(
      readText(app, `${APP_LINT_BASE_PATH}${PROPOSED_SUFFIX}`),
      renderAppLintBase(),
    );
    assert.equal(
      run.files[APP_OXLINTRC_PATH],
      contributionFingerprint(LEGACY),
      "l'empreinte reste : la passe d'après la migrera comme intacte",
    );
  });

  it("plage déjà au plancher, installation en retard : retenue, et le geste est de réinstaller", () => {
    // `upgrade --to` à version égale n'installe rien quand aucune plage ne
    // bouge : le nommer ferait tourner l'utilisateur en rond.
    const { app, run } = intactLegacy("1.94.0");
    assert.equal(readText(app, APP_OXLINTRC_PATH), LEGACY);
    const [held] = run.held;
    if (held === undefined) throw new Error("copie retenue attendue");
    assert.isFalse(held.raisedByUpgrade);
    assert.include(
      describeHeldContribution(held, false),
      "réinstaller les dépendances",
    );
  });

  it("au plancher installé : la grille livrée est posée et l'ancienne migrée", () => {
    const { app, run } = intactLegacy(floor);
    assert.deepEqual(run.held, []);
    assert.include(run.written, APP_LINT_BASE_PATH);
    assert.include(run.updated, APP_OXLINTRC_PATH);
    assert.equal(readText(app, APP_OXLINTRC_PATH), renderAppOxlintrc());
  });

  it("version non constatée (oxlint absent de node_modules) : rien ne retient la grille", () => {
    const { app, run } = intactLegacy(null);
    assert.deepEqual(run.held, []);
    assert.include(run.updated, APP_OXLINTRC_PATH);
    assert.equal(readText(app, APP_LINT_BASE_PATH), renderAppLintBase());
  });

  it("aucune grille et 1.94 installé : rien n'est posé, la grille livrée va à côté", () => {
    const app = generate();
    fs.rmSync(path.join(app, APP_LINT_BASE_PATH));
    fs.rmSync(path.join(app, APP_OXLINTRC_PATH));
    installOxlint(app, "1.94.0");
    const run = createAppContributionContext(app, { update: true });
    contribute(run.context);
    assert.deepEqual(run.written, []);
    assert.isNull(readText(app, APP_LINT_BASE_PATH));
    assert.isNull(
      readText(app, APP_OXLINTRC_PATH),
      "elle étendrait un fichier absent",
    );
    assert.equal(run.held.length, 1);
    assert.notProperty(run.files, APP_LINT_BASE_PATH);
  });

  it("en simulation, la semence suit une grille livrée qui SERAIT posée", () => {
    const app = generate();
    fs.rmSync(path.join(app, APP_LINT_BASE_PATH));
    fs.rmSync(path.join(app, APP_OXLINTRC_PATH));
    const run = createAppContributionContext(app, { dryRun: true });
    contribute(run.context);
    assert.include(run.written, APP_LINT_BASE_PATH);
    assert.include(run.written, APP_OXLINTRC_PATH);
    assert.isNull(readText(app, APP_OXLINTRC_PATH));
  });

  it("le rendu dit la raison et le geste ; la montée reste en attente", () => {
    const held = {
      file: APP_LINT_BASE_PATH,
      package: "oxlint",
      installed: "1.94.0",
      minVersion: floor,
      raisedByUpgrade: true,
    };
    const line = describeHeldContribution(held, false);
    assert.include(line, `oxlint 1.94.0 installé, la livraison exige ${floor}`);
    assert.include(line, `${APP_LINT_BASE_PATH}${PROPOSED_SUFFIX}`);
    assert.include(line, "nodefony upgrade --tooling");
    const sync = renderScaffoldSync(
      [
        {
          packageName: "nodefony",
          written: [],
          kept: [APP_LINT_BASE_PATH],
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

describe("oxlint déclaré ou non", () => {
  it("une application qui ne déclare pas oxlint ne reçoit aucune grille", () => {
    const app = generate();
    fs.rmSync(path.join(app, APP_LINT_BASE_PATH));
    fs.rmSync(path.join(app, APP_OXLINTRC_PATH));
    const manifestPath = path.join(app, "package.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      devDependencies?: Record<string, string>;
    };
    delete manifest.devDependencies?.["oxlint"];
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const run = createAppContributionContext(app, { update: true });
    contribute(run.context);
    assert.deepEqual(
      run.written.filter((f) => f.includes("oxlintrc")),
      [],
    );
    assert.isFalse(fs.existsSync(path.join(app, APP_OXLINTRC_PATH)));
    assert.isFalse(fs.existsSync(path.join(app, APP_LINT_BASE_PATH)));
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
