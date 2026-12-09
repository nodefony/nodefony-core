/// <reference types="node" />
import { expect } from "vitest";
import { join } from "node:path";
import {
  collectAssetSources,
  planAssetPublish,
} from "../../src/assets/collectAssets.js";

/**
 * `target` est un chemin de SYSTÈME DE FICHIERS : il n'alimente que `fs.mkdir`/`fs.cp`
 * (`assetsPublishCommand`) et n'entre jamais dans le `manifest.json`. Il porte donc le
 * séparateur natif — `\` sous Windows — et c'est correct. L'attendu se compose ici avec
 * `join()` pour affirmer la RELATION (« segment d'URL → sous-arbre de outDir ») sans rien
 * relâcher : le segment logique reste écrit en dur, seul le séparateur suit la plateforme.
 */
const OUT = "/out";

describe("planAssetPublish", () => {
  it("mappe chaque préfixe sur un sous-arbre miroir de outDir", () => {
    const plan = planAssetPublish(
      [
        { prefix: "/test/", dir: "/abs/test/public" },
        { prefix: "/_assets/studio/", dir: "/abs/studio/public/dist" },
      ],
      OUT,
    );
    expect(plan).to.deep.equal([
      { prefix: "/test/", dir: "/abs/test/public", target: join(OUT, "test") },
      {
        prefix: "/_assets/studio/",
        dir: "/abs/studio/public/dist",
        target: join(OUT, "_assets/studio"),
      },
    ]);
  });

  it("déduplique par préfixe (le dernier gagne, comme addMount)", () => {
    const plan = planAssetPublish(
      [
        { prefix: "/test/", dir: "/old" },
        { prefix: "/test/", dir: "/new" },
      ],
      "/out",
    );
    expect(plan).to.have.lengthOf(1);
    expect(plan[0]!.dir).to.equal("/new");
    expect(plan[0]!.target).to.equal(join(OUT, "test"));
  });

  it("préfixe racine `/` → cible = outDir lui-même", () => {
    const plan = planAssetPublish(
      [{ prefix: "/", dir: "/abs/public" }],
      "/out",
    );
    expect(plan[0]!.target).to.equal("/out");
  });

  it("préserve l'ordre d'insertion", () => {
    const plan = planAssetPublish(
      [
        { prefix: "/a/", dir: "/a" },
        { prefix: "/b/", dir: "/b" },
      ],
      "/out",
    );
    expect(plan.map((p) => p.prefix)).to.deep.equal(["/a/", "/b/"]);
  });
});

describe("collectAssetSources — la seule liste, lue par assets:publish ET proxy:generate", () => {
  it("🔴 les bundles front entrent dans la liste, même avant tout montage (commande console, #895)", () => {
    const sources = collectAssetSources(
      { mounts: [{ prefix: "/test/", dir: "/m/test/public" }] },
      {
        listEntries: () => [
          { publicPath: "/_assets/app/", outDir: "/m/app/public/dist" },
        ],
      },
    );
    expect(sources).to.deep.equal([
      { prefix: "/test/", dir: "/m/test/public" },
      { prefix: "/_assets/app/", dir: "/m/app/public/dist" },
    ]);
  });

  it("pose d'abord les montages des modules, puis les lit", () => {
    const mounts: { prefix: string; dir: string }[] = [];
    const sources = collectAssetSources(
      {
        mounts,
        mountModulePublics: () => {
          mounts.push({ prefix: "/demo/", dir: "/m/demo/public" });
        },
      },
      null,
    );
    expect(sources).to.deep.equal([
      { prefix: "/demo/", dir: "/m/demo/public" },
    ]);
  });

  it("un préfixe déjà monté par le service front n'apparaît qu'une fois — l'entrée déclarée gagne", () => {
    const sources = collectAssetSources(
      { mounts: [{ prefix: "/_assets/app/", dir: "/ancien" }] },
      { listEntries: () => [{ publicPath: "/_assets/app/", outDir: "/neuf" }] },
    );
    expect(sources).to.deep.equal([{ prefix: "/_assets/app/", dir: "/neuf" }]);
  });

  it("sans service statique ni front : liste vide, aucune erreur", () => {
    expect(collectAssetSources(undefined, undefined)).to.deep.equal([]);
  });
});
