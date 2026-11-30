/**
 * Aucun gabarit React ne prend l'index d'un tableau pour clé.
 *
 * Une application générée ne le voit pas : sa grille de lint n'a pas le plugin
 * React. Le dépôt du framework, lui, l'a — et refuse le code dès qu'il se sert
 * de son propre générateur (vécu : le premier module React généré dans le
 * dépôt). Le correctif de `App.tsx.tpl` couvrait le cas vu, pas la famille :
 * `ChatPeople.tsx.tpl` portait la même clé.
 *
 * La recherche porte sur tout `templates/`, pas sur une liste : un gabarit
 * ajouté demain avec la même clé est pris d'office.
 */
import { describe, it, assert } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEMPLATES = fileURLToPath(new URL("../../templates", import.meta.url));

/** Clé React tirée de la position dans le tableau (`key={i}`, `key={index}`…). */
const INDEX_KEY = /key=\{(?:i|idx|index)\}/u;

describe("gabarits React — jamais l'index d'un tableau pour clé", () => {
  const files = fs
    .globSync("**/*.{tsx,jsx}.tpl", { cwd: TEMPLATES })
    .map((f) => path.join(TEMPLATES, f));

  it("des gabarits React existent (sinon ce contrôle ne garde rien)", () => {
    assert.isAtLeast(files.length, 10, files.join("\n"));
  });

  it("⭐ aucun gabarit ne porte de clé par index", () => {
    const fautifs: string[] = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, n) => {
        if (INDEX_KEY.test(line)) {
          fautifs.push(`${path.relative(TEMPLATES, file)}:${n + 1}`);
        }
      });
    }
    assert.deepEqual(fautifs, []);
  });
});
