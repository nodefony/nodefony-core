/**
 * `doctor` — les gardes du projet sont-elles ARMÉES ?
 *
 * Un filet décroché ne fait pas de bruit : le lint passe, la forge est verte,
 * et plus rien ne retient `any` ni `@ts-ignore`. Ces cas éprouvent le seul
 * contrôle qui puisse le dire — et vérifient qu'il ne signale JAMAIS une
 * occurrence de code, ce que le linter fait déjà, et mieux.
 */
import { describe, it, beforeEach, afterEach } from "vitest";
import { assert } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkGuards, VERIFY_STEPS } from "../kernel/checks/guards";
import {
  parseSilencingDirective,
  reasonAbove,
  SILENCING_DIRECTIVE_PATTERN,
} from "../kernel/checks/directives";
import { sourceComments, withoutComments } from "../kernel/checks/sourceText";
import { editDistance, likelyTypo } from "../kernel/checks/runDoctor";

let racine = "";

/** Le manifeste d'un projet dont toutes les gardes tiennent. */
const MANIFESTE_SAIN = {
  scripts: {
    lint: "oxlint --deny-warnings",
    typecheck: "tsgo --noEmit",
    verify: "npm run typecheck && npm run lint && npm test",
  },
};

/** La configuration d'un linter dont toutes les règles mordent. */
const LINTER_SAIN = {
  rules: {
    "typescript/no-explicit-any": "warn",
    "typescript/ban-ts-comment": "warn",
  },
  overrides: [
    {
      files: ["**/*.test.ts", "**/tests/**/*.ts"],
      rules: { "typescript/no-explicit-any": "off" },
    },
  ],
};

const poser = (nom: string, contenu: unknown): void => {
  writeFileSync(
    path.join(racine, nom),
    typeof contenu === "string" ? contenu : JSON.stringify(contenu, null, 2),
    "utf8",
  );
};

const controler = () => checkGuards({ projectRoot: racine });

beforeEach(() => {
  racine = mkdtempSync(path.join(tmpdir(), "nf-guards-"));
  poser("package.json", MANIFESTE_SAIN);
  poser(".oxlintrc.json", LINTER_SAIN);
});

afterEach(() => {
  rmSync(racine, { recursive: true, force: true });
});

describe("checkGuards — un filet décroché ne fait pas de bruit", () => {
  it("un projet sain ne signale rien, et COMPTE ses gardes", () => {
    const r = controler();
    assert.lengthOf(r.findings, 0);
    // Le compte est ce que le sommaire affiche : « 5 gardes armées » dit plus
    // qu'un « rien à signaler », qui ne distingue pas d'un contrôle qui n'a
    // rien regardé.
    assert.equal(r.armed, 5);
  });

  it("🔴 `lint` sans `--deny-warnings` : la garde est là, mais ne retient rien", () => {
    poser("package.json", {
      scripts: { ...MANIFESTE_SAIN.scripts, lint: "oxlint" },
    });
    const r = controler();
    assert.equal(r.findings[0]?.kind, "lint-not-blocking");
    assert.include(r.findings[0]?.message ?? "", "--deny-warnings");
  });

  it("🔴 une règle désactivée GLOBALEMENT est signalée, avec son pourquoi", () => {
    poser(".oxlintrc.json", {
      rules: { ...LINTER_SAIN.rules, "typescript/no-explicit-any": "off" },
    });
    const r = controler();
    assert.equal(r.findings[0]?.kind, "rule-disabled");
    assert.include(r.findings[0]?.message ?? "", "no-explicit-any");
    assert.include(r.findings[0]?.message ?? "", "éteint le typage");
  });

  it('`0` désarme autant que `"off"` — et le tableau aussi', () => {
    poser(".oxlintrc.json", {
      rules: {
        "typescript/no-explicit-any": 0,
        "typescript/ban-ts-comment": ["off", {}],
      },
    });
    assert.lengthOf(controler().findings, 2);
  });

  it("la désactivation SOUS les tests est voulue — elle ne lève rien", () => {
    // C'est ce qui rend un `off` global difficile à repérer à l'œil : il
    // ressemble à celui-ci. Un contrôle qui crierait ici serait désactivé.
    assert.lengthOf(controler().findings, 0);
  });

  it("🔴 une exception LARGE est un `off` global qui n'en a pas l'air", () => {
    poser(".oxlintrc.json", {
      rules: LINTER_SAIN.rules,
      overrides: [
        {
          files: ["src/**/*.ts"],
          rules: { "typescript/no-explicit-any": "off" },
        },
      ],
    });
    const r = controler();
    assert.equal(r.findings[0]?.kind, "rule-disabled");
    assert.include(r.findings[0]?.message ?? "", "src/**/*.ts");
  });

  it("un `typecheck` absent est signalé — le bundler ne vérifie pas les types", () => {
    poser("package.json", {
      scripts: { lint: MANIFESTE_SAIN.scripts.lint },
    });
    const r = controler();
    assert.include(
      r.findings.map((f) => f.kind),
      "typecheck-missing",
    );
  });

  it("🔴 une chaîne `verify` amputée est signalée, en NOMMANT ce qui manque", () => {
    poser("package.json", {
      scripts: { ...MANIFESTE_SAIN.scripts, verify: "npm run lint" },
    });
    const r = controler();
    const f = r.findings.find((x) => x.kind === "verify-broken");
    assert.isDefined(f);
    for (const etape of VERIFY_STEPS.filter((e) => e !== "lint")) {
      assert.include(f?.message ?? "", etape);
    }
  });

  it("un manifeste illisible se DIT, il ne se lit pas comme un quitus", () => {
    poser("package.json", "{ ceci n'est pas du JSON");
    const r = controler();
    assert.isTrue(r.manifestUnreadable);
    // Rien n'est affirmé sur ce qu'on n'a pas pu lire.
    assert.lengthOf(
      r.findings.filter((f) => f.file === "package.json"),
      0,
    );
  });

  it("🔴 aucun manquement ne porte sur une OCCURRENCE de code", () => {
    // Le ticket le dit en toutes lettres, et ce cas est là pour que personne ne
    // l'ajoute plus tard : un contrôle recopié en expression régulière se
    // tromperait sur les commentaires et les chaînes, et divergerait du linter.
    poser("package.json", { scripts: {} });
    poser(".oxlintrc.json", { rules: {} });
    for (const f of controler().findings) {
      assert.oneOf(f.file, ["package.json", ".oxlintrc.json"]);
    }
  });

  it("la configuration du linter accepte les COMMENTAIRES", () => {
    // Celle du dépôt en porte : les refuser rendrait le contrôle aveugle
    // exactement là où il doit voir.
    poser(
      ".oxlintrc.json",
      '{\n  // une règle, et son pourquoi\n  "rules": { "typescript/no-explicit-any": "off" }\n}',
    );
    const r = controler();
    assert.isFalse(r.linterUnreadable);
    assert.equal(r.findings[0]?.kind, "rule-disabled");
  });

  it("un commentaire en FIN de ligne ne rend pas la configuration illisible", () => {
    poser(
      ".oxlintrc.json",
      '{\n  "rules": { "typescript/no-explicit-any": "off" } // coupée\n}',
    );
    const r = controler();
    assert.isFalse(r.linterUnreadable);
    assert.equal(r.findings[0]?.kind, "rule-disabled");
  });

  it("⭐ une grille qui ÉTEND la grille livrée arme les règles de celle-ci (#1283)", () => {
    poser("nodefony.oxlintrc.json", LINTER_SAIN);
    poser(".oxlintrc.json", {
      extends: ["./nodefony.oxlintrc.json"],
      ignorePatterns: ["dist/**"],
    });
    const r = controler();
    assert.isFalse(r.linterUnreadable);
    assert.lengthOf(r.findings, 0);
    assert.equal(r.armed, 5);
  });

  it("la grille de l'application prime sur celle qu'elle étend", () => {
    poser("nodefony.oxlintrc.json", LINTER_SAIN);
    poser(".oxlintrc.json", {
      extends: ["./nodefony.oxlintrc.json"],
      rules: { "typescript/no-explicit-any": "off" },
    });
    const r = controler();
    assert.equal(r.findings[0]?.kind, "rule-disabled");
  });

  it("🔴 une grille étendue ABSENTE rend la configuration illisible — oxlint refuserait tout", () => {
    poser(".oxlintrc.json", { extends: ["./nodefony.oxlintrc.json"] });
    assert.isTrue(controler().linterUnreadable);
  });

  it("un cycle d'extensions est illisible, sans boucler", () => {
    poser("a.json", { extends: ["./.oxlintrc.json"] });
    poser(".oxlintrc.json", { extends: ["./a.json"] });
    assert.isTrue(controler().linterUnreadable);
  });
});

describe("--env — une faute de frappe ne doit pas rendre un rapport plausible", () => {
  it("🔴 `produntion` est refusé, et le bon mot est proposé", () => {
    // Vécu : le rapport sortait COMPLET, verdict compris, sur un environnement
    // qui n'existe nulle part — le mot inventé s'affichait dans chaque phrase.
    assert.equal(likelyTypo("produntion"), "production");
  });

  it("les modes connus passent, évidemment", () => {
    for (const mode of ["production", "development", "dev", "prod", "test"]) {
      assert.isNull(likelyTypo(mode));
    }
  });

  it("🔴 un environnement de DÉPLOIEMENT libre reste accepté", () => {
    // Refuser tout inconnu rendrait l'option inutilisable là où elle sert : la
    // liste des environnements de déploiement est ouverte par construction.
    for (const libre of ["preprod", "staging", "qa", "recette", "canary"]) {
      assert.isNull(likelyTypo(libre), libre);
    }
  });

  it("la casse ne fabrique pas une faute", () => {
    assert.isNull(likelyTypo("PRODUCTION"));
  });

  it("la distance est bornée — on ne mesure pas, on tranche", () => {
    assert.equal(editDistance("production", "production"), 0);
    assert.equal(editDistance("produntion", "production"), 1);
    assert.isAbove(editDistance("a", "abcdefghij"), 3);
  });
});

/**
 * 🔴 Ce que le contrôle ne voyait PAS : l'ABSENCE.
 *
 * Il n'incrémentait `armed` que faute d'avoir trouvé un `off` — donc une règle
 * jamais déclarée, un `lint` inexistant et un `verify` absent comptaient tous
 * comme des gardes en place. Un projet sans le moindre filet s'entendait dire
 * « 3 gardes armées » : le contrôle reproduisait exactement le mode de
 * défaillance qu'il existe pour attraper.
 */
describe("checkGuards — une garde ABSENTE n'est pas une garde armée", () => {
  it("⭐ configuration VIDE et aucun script : rien n'est compté armé", () => {
    poser("package.json", { scripts: {} });
    poser(".oxlintrc.json", {});
    const r = controler();
    assert.equal(r.armed, 0, "aucune garde n'existe : le compte doit être nul");
    const kinds = r.findings.map((f) => f.kind).sort();
    assert.deepStrictEqual(kinds, [
      "lint-missing",
      "rule-missing",
      "rule-missing",
      "typecheck-missing",
      "verify-missing",
    ]);
  });

  it("🔴 une règle jamais déclarée est signalée — elle ne dit rien", () => {
    poser(".oxlintrc.json", { rules: {} });
    const r = controler();
    assert.lengthOf(r.findings, 2);
    assert.equal(r.findings[0]?.kind, "rule-missing");
    assert.include(r.findings[0]?.message ?? "", "n'est déclarée nulle part");
  });

  it("la CATÉGORIE qui l'active suffit — sans nommer la règle", () => {
    // Constaté en exécutant oxlint catégorie par catégorie : `no-explicit-any`
    // est dans `restriction`, `ban-ts-comment` dans `pedantic`. Un projet qui
    // les retient a la garde, et crier ici l'apprendrait à ignorer `doctor`.
    poser(".oxlintrc.json", {
      categories: { restriction: "warn", pedantic: "warn" },
      rules: {},
    });
    const r = controler();
    assert.lengthOf(r.findings, 0);
    assert.equal(r.armed, 5);
  });

  it("une catégorie posée à `off` n'arme rien", () => {
    poser(".oxlintrc.json", {
      categories: { restriction: "off", pedantic: "allow" },
      rules: {},
    });
    assert.lengthOf(controler().findings, 2);
  });

  it('🔴 `"allow"` est le mot d\'oxlint pour `off` — il désarme aussi', () => {
    poser(".oxlintrc.json", {
      rules: {
        "typescript/no-explicit-any": "allow",
        "typescript/ban-ts-comment": ["allow"],
      },
    });
    const r = controler();
    assert.lengthOf(r.findings, 2);
    assert.equal(r.findings[0]?.kind, "rule-disabled");
  });

  it("l'alias `@typescript-eslint/…` compte — oxlint l'accepte", () => {
    poser(".oxlintrc.json", {
      rules: {
        "@typescript-eslint/no-explicit-any": "warn",
        "ban-ts-comment": "error",
      },
    });
    const r = controler();
    assert.lengthOf(
      r.findings,
      0,
      "ce sont les MÊMES règles, écrites autrement",
    );
    assert.equal(r.armed, 5);
  });

  it("…et le même alias posé à `off` ne passe pas non plus", () => {
    poser(".oxlintrc.json", {
      rules: {
        "@typescript-eslint/no-explicit-any": "off",
        "typescript/ban-ts-comment": "warn",
      },
    });
    const r = controler();
    assert.lengthOf(r.findings, 1);
    assert.equal(r.findings[0]?.kind, "rule-disabled");
  });

  it("🔴 sans script `lint`, la configuration du linter ne garde plus rien", () => {
    poser("package.json", {
      scripts: {
        typecheck: "tsgo --noEmit",
        verify: VERIFY_STEPS.join(" && "),
      },
    });
    const r = controler();
    assert.equal(r.findings[0]?.kind, "lint-missing");
  });

  it("🔴 sans chaîne `verify`, rien n'enchaîne les contrôles", () => {
    poser("package.json", {
      scripts: { lint: "oxlint --deny-warnings", typecheck: "tsgo --noEmit" },
    });
    const r = controler();
    assert.equal(r.findings[0]?.kind, "verify-missing");
    for (const etape of VERIFY_STEPS) {
      assert.include(r.findings[0]?.message ?? "", etape);
    }
  });
});

/**
 * 🔴 Une garde armée dans la configuration peut être décrochée LIGNE PAR LIGNE
 * (#1149) : `// eslint-disable-next-line …` au-dessus d'une vraie erreur, et le
 * lint passe. Ni le linter ni le compilateur ne jugent ces directives.
 */
describe("checkGuards — un contrôle mis en sourdine dans le code", () => {
  /** Pose un fichier sous la racine, dossiers compris. */
  const source = (rel: string, contenu: string): void => {
    const full = path.join(racine, ...rel.split("/"));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, contenu, "utf8");
  };
  const sourdines = () =>
    controler().findings.filter((f) => f.kind === "check-silenced");

  const DEPRECIE =
    'import { z } from "zod";\n' +
    "export const schema = z.object({\n" +
    "  // eslint-disable-next-line typescript/no-deprecated\n" +
    "  email: z.string().email(),\n" +
    "});\n";

  it("🔴 une directive SANS raison est un manquement : fichier, ligne, règle tue, geste", () => {
    source("nodefony/controller/UserController.ts", DEPRECIE);
    const [f, ...reste] = sourdines();
    assert.lengthOf(reste, 0);
    assert.equal(f?.file, "nodefony/controller/UserController.ts:3");
    assert.include(f?.message ?? "", "typescript/no-deprecated");
    assert.include(f?.message ?? "", "sans dire pourquoi");
    // `no-deprecated` : le message du linter porte le remplaçant.
    assert.include(f?.message ?? "", "REMPLAÇANT");
    assert.include(f?.message ?? "", "-- raison");
  });

  it("⭐ la même directive AVEC sa raison est une exception énoncée : listée, jamais refusée", () => {
    source(
      "nodefony/controller/UserController.ts",
      DEPRECIE.replace(
        "no-deprecated\n",
        "no-deprecated -- le schéma du client tiers l'exige encore\n",
      ),
    );
    const r = controler();
    assert.lengthOf(sourdines(), 0);
    assert.lengthOf(r.silencedNotices ?? [], 1);
    assert.include(
      r.silencedNotices?.[0]?.message ?? "",
      "le schéma du client tiers",
    );
    assert.equal(
      r.silencedNotices?.[0]?.file,
      "nodefony/controller/UserController.ts:3",
    );
  });

  it("⭐ la raison écrite dans un commentaire `//` JUSTE AU-DESSUS est acceptée (#1284)", () => {
    source(
      "nodefony/controller/UserController.ts",
      DEPRECIE.replace(
        "  // eslint-disable-next-line",
        "  // le schéma du client tiers\n  // l'exige encore\n  // eslint-disable-next-line",
      ),
    );
    const r = controler();
    assert.lengthOf(sourdines(), 0);
    assert.lengthOf(r.silencedNotices ?? [], 1);
    assert.include(
      r.silencedNotices?.[0]?.message ?? "",
      "raison déclarée : « le schéma du client tiers l'exige encore »",
    );
    // La ligne rapportée est celle de la DIRECTIVE, pas de sa raison.
    assert.equal(
      r.silencedNotices?.[0]?.file,
      "nodefony/controller/UserController.ts:5",
    );
  });

  it("🔴 séparée de son commentaire par une ligne vide, la directive reste SANS raison", () => {
    source(
      "nodefony/controller/UserController.ts",
      DEPRECIE.replace(
        "  // eslint-disable-next-line",
        "  // le schéma du client tiers l'exige encore\n\n  // eslint-disable-next-line",
      ),
    );
    const [f, ...reste] = sourdines();
    assert.lengthOf(reste, 0);
    assert.equal(f?.file, "nodefony/controller/UserController.ts:5");
    assert.include(f?.message ?? "", "juste au-dessus");
  });

  it("🔴 `@ts-ignore` dans un contrôleur est refusé ; dans un test, rien", () => {
    source(
      "nodefony/controller/A.ts",
      "// @ts-ignore\nexport const x: number = 'a';\n",
    );
    source("nodefony/controller/A.test.ts", "// @ts-ignore\nconst y = 1;\n");
    source("nodefony/tests/b.ts", "// @ts-ignore\nconst z = 1;\n");
    const [f, ...reste] = sourdines();
    assert.lengthOf(reste, 0);
    assert.equal(f?.file, "nodefony/controller/A.ts:1");
    assert.include(f?.message ?? "", "vérificateur de types");
    assert.include(f?.message ?? "", "@ts-expect-error -- raison");
  });

  it("le code d'un MODULE et du front est lu ; un module nommé `test` n'est pas un décor", () => {
    source("modules/test/nodefony/service/S.ts", "/* oxlint-disable */\n");
    source("frontend/src/App.tsx", "// oxlint-disable-next-line no-console\n");
    const fichiers = sourdines()
      .map((f) => f.file)
      .sort();
    assert.deepEqual(fichiers, [
      "frontend/src/App.tsx:1",
      "modules/test/nodefony/service/S.ts:1",
    ]);
    assert.include(
      sourdines().find((f) => f.file.startsWith("modules"))?.message ?? "",
      "TOUTES les règles",
    );
  });

  it("une configuration, un script, et le code que le linter IGNORE restent libres", () => {
    poser(".oxlintrc.json", { ...LINTER_SAIN, ignorePatterns: ["**/*_pb.ts"] });
    source("nodefony/config/security.ts", "// @ts-ignore\n");
    source("frontend/vite.config.ts", "// eslint-disable-next-line\n");
    source("nodefony/scripts/seed.ts", "// @ts-ignore\n");
    source("nodefony/proto/api_pb.ts", "/* eslint-disable */\n");
    assert.lengthOf(sourdines(), 0);
  });

  it("🔴 une directive CITÉE (chaîne, milieu de phrase) ne fait rien taire", () => {
    source(
      "nodefony/controller/Doc.ts",
      'export const aide = "// eslint-disable-next-line no-console";\n' +
        "// On n'écrit jamais @ts-ignore : on corrige.\n" +
        "/** Ce contrôleur n'emploie aucun eslint-disable. */\n",
    );
    assert.lengthOf(sourdines(), 0);
  });
});

describe("parseSilencingDirective — une seule définition des directives", () => {
  it("lit les règles et la raison d'une directive du linter", () => {
    assert.deepEqual(
      parseSilencingDirective(" eslint-disable-next-line a/b, c -- parce que"),
      {
        tool: "linter",
        directive: "eslint-disable-next-line",
        rules: ["a/b", "c"],
        reason: "parce que",
      },
    );
    assert.deepEqual(parseSilencingDirective(" oxlint-disable")?.rules, []);
    assert.isNull(parseSilencingDirective(" eslint-disable-line x")?.reason);
  });

  it("la description d'une directive TypeScript est le texte qui la suit", () => {
    assert.equal(
      parseSilencingDirective(" @ts-expect-error: le type amont ment")?.reason,
      "le type amont ment",
    );
    assert.isNull(parseSilencingDirective(" @ts-nocheck")?.reason);
  });

  it("seul le DÉBUT du commentaire compte, et `eslint-enable` ne tait rien", () => {
    for (const corps of [
      " voir eslint-disable plus bas",
      " eslint-enable no-console",
      " eslint-disabled",
      " @ts-ignored",
    ]) {
      assert.isNull(parseSilencingDirective(corps), corps);
    }
    // L'astérisque d'une ligne de bloc n'est pas du texte.
    assert.equal(
      parseSilencingDirective("*\n * @ts-ignore")?.directive,
      "@ts-ignore",
    );
  });

  it("la raison AU-DESSUS : le seul bloc `//` collé, rompu par tout le reste (#1284)", () => {
    const raison = (texte: string): string | null => {
      const cs = sourceComments(texte);
      const i = cs.findIndex((c) => parseSilencingDirective(c.body) !== null);
      return reasonAbove(cs, i);
    };
    const D = "// oxlint-disable-next-line no-console\nconsole.log(1);\n";
    assert.equal(
      raison("// trace voulue\n//\n// en dev\n" + D),
      "trace voulue en dev",
    );
    assert.equal(raison("  // indentée\n  " + D), "indentée");
    for (const avant of [
      "// trop loin\n\n", // ligne vide
      "// coupée\nconst a = 1;\n", // ligne de code
      "const a = 1; // fin de ligne\n", // commentaire de fin de ligne
      "/* bloc */\n", // pas un `//`
      "// @ts-ignore\n", // une autre directive n'est pas une raison
      "//\n", // vide
      "", // rien
    ]) {
      assert.isNull(raison(avant + D), JSON.stringify(avant));
    }
  });

  it("le motif du banc reconnaît chaque directive que le contrôle juge", () => {
    for (const directive of [
      "eslint-disable",
      "eslint-disable-line",
      "eslint-disable-next-line",
      "oxlint-disable",
      "oxlint-disable-line",
      "oxlint-disable-next-line",
      "@ts-ignore",
      "@ts-nocheck",
      "@ts-expect-error",
    ]) {
      assert.isNotNull(parseSilencingDirective(directive), directive);
      assert.match(directive, SILENCING_DIRECTIVE_PATTERN, directive);
    }
  });
});

describe("sourceComments — l'envers de withoutComments", () => {
  it("rend chaque commentaire avec sa ligne ; une chaîne et une URL n'en ouvrent pas", () => {
    const texte =
      'const u = "https://x.test"; // alpha\n' +
      "const s = '// pas un commentaire';\n" +
      "/* beta\n   lignes */\n" +
      "// gamma\n";
    assert.deepEqual(sourceComments(texte), [
      { body: " alpha", line: 1, kind: "line", ownLine: false },
      { body: " beta\n   lignes ", line: 3, kind: "block", ownLine: true },
      { body: " gamma", line: 5, kind: "line", ownLine: true },
    ]);
    // La même passe : le code rendu ne contient plus aucun des trois.
    const code = withoutComments(texte);
    for (const mot of ["alpha", "beta", "gamma"]) {
      assert.notInclude(code, ` ${mot}`);
    }
    assert.include(code, "https://x.test");
  });
});
