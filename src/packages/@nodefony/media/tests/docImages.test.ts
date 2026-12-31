/**
 * Les images de la documentation média sont PRODUITES (scripts/figures/build.mjs) : ce test rejoue le
 * rendu et échoue si un fichier de docs/images a dévié de sa source — retouché à la main, périmé, ou
 * resté là sans plus être produit.
 *
 * Les courbes demandent le moteur du core (dépôt voisin, ou NODEFONY_CORE) : sans lui, seules les
 * planches sont jugées.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  engineAvailable,
  imagesDir,
  renderCharts,
  renderPlates,
} from "../scripts/figures/build.mjs";

/** Les fichiers qui ne sont plus ce que le rendu produit. */
function stale(images: ReadonlyMap<string, string>): string[] {
  const names: string[] = [];
  for (const [name, svg] of images) {
    let onDisk = "";
    try {
      onDisk = readFileSync(path.join(imagesDir, name), "utf8");
    } catch {
      // absent : périmé
    }
    if (onDisk !== svg) names.push(name);
  }
  return names;
}

describe("images de la documentation média", () => {
  it("les planches sont celles que le rendu produit", () => {
    expect(stale(renderPlates())).toEqual([]);
  });

  it.skipIf(!engineAvailable)(
    "les courbes aussi, et le dossier ne porte aucun autre dessin",
    async () => {
      const charts = await renderCharts();
      expect(stale(charts)).toEqual([]);
      const produced = new Set([...renderPlates().keys(), ...charts.keys()]);
      expect(readdirSync(imagesDir).filter(
          (f) => f.endsWith(".svg") && !produced.has(f),
        )).toEqual(
        [],
      );
    },
    60_000,
  );
});
