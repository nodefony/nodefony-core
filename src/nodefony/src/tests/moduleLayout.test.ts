/// <reference types="node" />
import { describe, it } from "vitest";
import { assert } from "vitest";
import {
  resolveModuleLayout,
  selectModuleDir,
} from "../cli/scaffold/moduleLayout";

/**
 * Le layout se CONSTATE dans les workspaces — il ne se devine ni au nom du
 * dépôt, ni à un chemin en dur. Ces cas sont ceux qui existent vraiment : une
 * app générée, le dépôt du framework, et un monorepo tiers quelconque.
 */
describe("scaffold — layout des modules", () => {
  it("app générée (workspaces modules/*) : modules/, scope dérivé du nom", () => {
    const layout = resolveModuleLayout(
      { name: "ma-boutique", workspaces: ["modules/*"] },
      "ma-boutique",
    );
    assert.equal(layout.kind, "modules");
    assert.equal(layout.createDir, "modules");
    assert.equal(layout.scope, "@ma-boutique");
    assert.isTrue(layout.workspaceDeclared);
  });

  it("app SANS workspaces : modules/ à déclarer (l'appelant doit le poser)", () => {
    const layout = resolveModuleLayout({ name: "neuve" }, "neuve");
    assert.equal(layout.createDir, "modules");
    assert.isFalse(layout.workspaceDeclared);
    assert.deepEqual(layout.targetDirs, ["modules"]);
  });

  it("dépôt du framework : le module naît dans src/packages/@nodefony, scopé @nodefony", () => {
    const layout = resolveModuleLayout(
      {
        name: "nodefony-core",
        workspaces: [
          "src/nodefony",
          "src/packages/@nodefony/*",
          "src/modules/*",
        ],
      },
      "nodefony-core",
    );
    assert.equal(layout.kind, "packages");
    assert.equal(layout.createDir, "src/packages/@nodefony");
    assert.equal(layout.scope, "@nodefony");
    // Le dépôt déclare déjà son workspace : on ne touche NI aux workspaces NI
    // aux scripts de la racine (turbo pilote déjà la chaîne).
    assert.isTrue(layout.workspaceDeclared);
    // `src/nodefony` n'est pas un dossier de modules (pas de `/*`) : exclu.
    assert.deepEqual(layout.targetDirs, [
      "src/packages/@nodefony",
      "src/modules",
    ]);
  });

  it("le scope n'est PAS écrit en dur : un autre monorepo prend le sien", () => {
    const layout = resolveModuleLayout(
      { name: "acme-mono", workspaces: ["libs/@acme/*"] },
      "acme-mono",
    );
    assert.equal(layout.kind, "packages");
    assert.equal(layout.createDir, "libs/@acme");
    assert.equal(layout.scope, "@acme");
  });

  it("workspaces écrits avec des séparateurs Windows : normalisés avant filtrage", () => {
    const layout = resolveModuleLayout(
      { name: "mono", workspaces: ["src\\packages\\@nodefony\\*"] },
      "mono",
    );
    assert.equal(layout.kind, "packages");
    assert.equal(layout.createDir, "src/packages/@nodefony");
    assert.equal(layout.scope, "@nodefony");
  });

  describe("--dir : choisir PARMI les dossiers de workspaces déclarés", () => {
    const framework = () =>
      resolveModuleLayout(
        {
          name: "nodefony-core",
          workspaces: [
            "src/nodefony",
            "src/packages/@nodefony/*",
            "src/modules/*",
          ],
        },
        "nodefony-core",
      );

    it("dossier NON scopé (src/modules) : module PRIVÉ, sous le scope du dépôt", () => {
      const layout = selectModuleDir(framework(), "src/modules", "langchain");
      assert.equal(layout.kind, "modules");
      assert.equal(layout.createDir, "src/modules");
      // `@nodefony/langchain`, comme `@nodefony/mediasoup` — pas `@nodefony-core`.
      assert.equal(layout.scope, "@nodefony");
      assert.isTrue(layout.workspaceDeclared);
    });

    it("dossier complet du module (src/modules/<nom>) : même choix", () => {
      const layout = selectModuleDir(
        framework(),
        "src/modules/langchain",
        "langchain",
      );
      assert.equal(layout.createDir, "src/modules");
      assert.equal(layout.kind, "modules");
    });

    it("racine du projet (`--dir .`, sens d'avant) : layout inchangé", () => {
      assert.deepEqual(selectModuleDir(framework(), "", "x"), framework());
      assert.deepEqual(selectModuleDir(framework(), ".", "x"), framework());
    });

    it("séparateurs Windows : normalisés avant comparaison", () => {
      const layout = selectModuleDir(framework(), "src\\modules\\", "x");
      assert.equal(layout.createDir, "src/modules");
    });

    it("dossier NON déclaré : refusé, et les dossiers possibles sont nommés", () => {
      assert.throws(
        () => selectModuleDir(framework(), "src/ailleurs", "x"),
        /src\/packages\/@nodefony, src\/modules/u,
      );
      // Un dossier de module dont le dernier segment n'est PAS le nom demandé
      // n'est pas « le dossier complet » : refusé aussi.
      assert.throws(
        () => selectModuleDir(framework(), "src/modules/autre", "x"),
        /n'est pas un dossier de modules déclaré/u,
      );
    });

    it("dossier scopé choisi : paquet PUBLIABLE sous SON scope", () => {
      const layout = selectModuleDir(
        resolveModuleLayout(
          { name: "mono", workspaces: ["apps/*", "libs/@acme/*"] },
          "mono",
        ),
        "libs/@acme",
        "x",
      );
      assert.equal(layout.kind, "packages");
      assert.equal(layout.scope, "@acme");
    });
  });

  it("nom d'app déjà scopé : le scope du module reste un seul segment", () => {
    const layout = resolveModuleLayout(
      { name: "@acme/boutique", workspaces: ["modules/*"] },
      "boutique",
    );
    assert.equal(layout.scope, "@acme-boutique");
  });
});
