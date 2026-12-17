import { describe, it } from "vitest";
import { assert } from "vitest";
import {
  gateLightRun,
  gatedByLightRunReason,
  lightRunNotFoundHint,
  lightRunRefusal,
  loadFailureNotFoundHint,
  parseRunManifest,
  type IModuleEntry,
} from "../kernel/moduleGating";

/**
 * SPEC — le run allégé d'une commande de module (ADR-0032), par ses fonctions
 * pures. Le câblage dans le vrai démarrage est gardé à part, par
 * `lightRunBoot.test.ts` (binaire réel, application jetable) ; la cohérence des
 * déclarations du dépôt, par `lightRunDeclarations.test.ts`.
 */

const entrees = (...noms: string[]): IModuleEntry[] =>
  noms.map((name) => ({ name }));

describe("parseRunManifest — ce qu'un paquet DÉCLARE de son rapport au run", () => {
  it("rend null quand le paquet ne dit rien du run — le cas courant", () => {
    assert.isNull(parseRunManifest({ name: "x" }));
    assert.isNull(parseRunManifest({ nodefony: { stores: ["session"] } }));
    assert.isNull(parseRunManifest({ nodefony: null }));
    assert.isNull(parseRunManifest(null));
    assert.isNull(parseRunManifest("pas un objet"));
  });

  it("lit servesTraffic seul", () => {
    assert.deepEqual(parseRunManifest({ nodefony: { servesTraffic: true } }), {
      servesTraffic: true,
      loadAllModulesFor: [],
    });
  });

  it("lit loadAllModulesFor seul, et ne garde que les chaînes", () => {
    assert.deepEqual(
      parseRunManifest({
        nodefony: { loadAllModulesFor: ["a:b", 3, null, "c"] },
      }),
      { servesTraffic: false, loadAllModulesFor: ["a:b", "c"] },
    );
  });

  it('n\'accepte que le booléen true — une chaîne "true" ne déclare rien', () => {
    assert.isNull(parseRunManifest({ nodefony: { servesTraffic: "true" } }));
  });
});

describe("gateLightRun — la règle du run allégé", () => {
  it("un module qui ne déclare rien reste chargé — le comportement d'avant", () => {
    const entries = entrees("a", "b");
    const r = gateLightRun(entries, [null, null], "app:worker");
    assert.deepEqual(r.entries, entries);
    assert.deepEqual(r.gated, []);
  });

  it("écarte un module servesTraffic, en gardant l'ORDRE des autres", () => {
    const r = gateLightRun(
      entrees("orm", "web", "bus", "admin"),
      [
        null,
        { servesTraffic: true, loadAllModulesFor: [] },
        null,
        { servesTraffic: true, loadAllModulesFor: [] },
      ],
      "app:worker",
    );
    assert.deepEqual(
      r.entries.map((e) => e.name),
      ["orm", "bus"],
    );
    assert.deepEqual(
      r.gated.map((g) => g.module),
      ["web", "admin"],
    );
    assert.strictEqual(r.gated[0]?.reason, gatedByLightRunReason("app:worker"));
    assert.include(r.gated[0]?.reason ?? "", '"app:worker"');
  });

  it("charge TOUT quand un module servesTraffic déclare la commande demandée", () => {
    const entries = entrees("orm", "front");
    const r = gateLightRun(
      entries,
      [null, { servesTraffic: true, loadAllModulesFor: ["front:build"] }],
      "front:build",
    );
    assert.strictEqual(r.entries, entries, "même tableau, aucune copie");
    assert.deepEqual(r.gated, []);
  });

  it("charge TOUT quand un module SANS servesTraffic déclare la commande", () => {
    const r = gateLightRun(
      entrees("ai", "front"),
      [
        { servesTraffic: false, loadAllModulesFor: ["ai:stdio"] },
        { servesTraffic: true, loadAllModulesFor: [] },
      ],
      "ai:stdio",
    );
    assert.deepEqual(
      r.entries.map((e) => e.name),
      ["ai", "front"],
    );
  });

  it("une commande déclarée par un AUTRE nom n'empêche pas l'allègement", () => {
    const r = gateLightRun(
      entrees("front"),
      [{ servesTraffic: true, loadAllModulesFor: ["front:build"] }],
      "app:worker",
    );
    assert.deepEqual(r.entries, []);
    assert.deepEqual(
      r.gated.map((g) => g.module),
      ["front"],
    );
  });
});

describe("messages — le refus et l'indice disent le geste qui répare", () => {
  it("le refus nomme la commande, les modules écartés, le fichier et le remède", () => {
    const m = lightRunRefusal(
      "app:serve",
      ["@nodefony/studio", "@nodefony/frontend"],
      "/app/modules/web/package.json",
    );
    assert.include(m, "Démarrage refusé");
    assert.include(m, '"app:serve"');
    assert.include(m, "@nodefony/studio, @nodefony/frontend");
    assert.include(m, "/app/modules/web/package.json");
    assert.include(m, "Remède");
    assert.include(m, '"loadAllModulesFor"');
  });

  it("le refus reste actionnable quand le module porteur est inconnu", () => {
    assert.include(
      lightRunRefusal("x:y", ["w"], null),
      "le package.json du module qui l'enregistre",
    );
  });

  it("l'indice d'une commande introuvable nomme les modules écartés", () => {
    const m = lightRunNotFoundHint("front:bild", ["@nodefony/frontend"]);
    assert.include(m, "@nodefony/frontend");
    assert.include(m, '"front:bild"');
    assert.include(m, '"loadAllModulesFor"');
  });

  it("l'indice d'une commande introuvable nomme le module dont l'IMPORT a échoué, et sa cause (#1321)", () => {
    const m = loadFailureNotFoundHint("casse:run", [
      { module: "faux-casse", reason: "boum à l'import", phase: "load" },
      { module: "autre", reason: "hook en échec", phase: "lifecycle" },
    ]);
    assert.isNotNull(m);
    assert.include(m, "faux-casse (boum à l'import)");
    assert.include(m, '"casse:run"');
    // Un échec de cycle de vie n'a pas empêché les commandes d'exister.
    assert.notInclude(m, "autre");
  });

  it("aucun import en échec : pas d'indice", () => {
    assert.isNull(loadFailureNotFoundHint("x", []));
    assert.isNull(
      loadFailureNotFoundHint("x", [
        { module: "m", reason: "r", phase: "init" },
      ]),
    );
  });
});
