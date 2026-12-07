import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { version } from "../../package.json";
import {
  getScaffoldContext,
  hydrateQuestion,
  runScaffold,
} from "../cli/scaffold/engine";
import { scaffoldQuestion } from "../cli/scaffold/interactive";
import { getScaffoldSpec } from "../cli/scaffold/spec";

/**
 * La cible d'un scaffold IN-PROJECT n'est jamais du texte libre : la liste
 * des cibles est connue du projet. Vécu dans le terminal de développement :
 * `create notification`, réponse `app` à « Cible (vide = app racine…) », refus
 * « module « app » introuvable » APRÈS tout le dialogue — la liste exacte
 * n'apparaissait que dans le message d'erreur. Studio avait déjà la règle,
 * le terminal non : elle vit désormais dans `hydrateQuestion`, que les deux
 * appellent.
 */
let tmp = "";
let app = "";

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "nf-create-target-"));
  app = path.join(tmp, "ciblapp");
  runScaffold(
    {
      type: "app",
      answers: {
        name: "ciblapp",
        preset: "minimal",
        frontend: "none",
        demo: false,
      },
      dir: app,
      force: false,
    },
    version,
  );
  runScaffold(
    {
      type: "module",
      answers: { name: "shop", controller: "none", service: false },
      dir: app,
      force: false,
    },
    version,
  );
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** Les questions `module` de toutes les sortes de scaffold. */
const moduleQuestions = getScaffoldSpec().flatMap((spec) =>
  spec.questions
    .filter((q) => q.key === "module")
    .map((q) => ({ type: spec.type, question: q })),
);

describe("cible d'un scaffold — un menu des cibles réelles", () => {
  it("chaque sorte qui demande une cible la tire du projet", () => {
    expect(moduleQuestions.length).toBeGreaterThan(0);
    for (const { type, question } of moduleQuestions) {
      expect(question.optionsFrom, type).toBe("targets");
    }
  });

  it.each(moduleQuestions)(
    '$type : l\'app racine vaut "", chaque module son nom de paquet',
    ({ question }) => {
      const context = getScaffoldContext(app);
      expect(context).not.toBeNull();
      const hydrated = hydrateQuestion(question, context);
      expect(hydrated.type).toBe("choice");
      expect(hydrated.choices).toEqual([
        { value: "", label: "ciblapp", hint: "application racine" },
        { value: "@ciblapp/shop", label: "@ciblapp/shop", hint: "module" },
      ]);
      expect(hydrated.default).toBe("");
      // Le terminal en fait un SELECT, pas une saisie.
      expect(scaffoldQuestion(hydrated).kind).toBe("select");
    },
  );

  it("hors projet, la question reste une saisie (rien à lister)", () => {
    const first = moduleQuestions[0];
    if (first === undefined) throw new Error("aucune question de cible");
    expect(hydrateQuestion(first.question, null).type).toBe("string");
  });
});
