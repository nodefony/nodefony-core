/**
 * Partage de l'instance Vite entre Vue et React (#1163) : la décision se lit
 * sur ce qui est INSTALLÉ chez l'application — rolldown tel que SON vite le
 * résout —, jamais sur le dépôt du framework.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  detectVueSharing,
  judgeVueSharing,
  versionAtLeast,
} from "../../src/vueSharing";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** Pose `node_modules/<nom>/package.json` sous `dir`. */
function install(dir: string, name: string, version: string): string {
  const pkg = path.join(dir, "node_modules", ...name.split("/"));
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version }));
  return pkg;
}

/** Une application : vite à la racine, rolldown à côté ou niché sous vite. */
function app(vite: string, rolldown: string | null, nested = false): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nf-vue-sharing-"));
  roots.push(root);
  const viteDir = install(root, "vite", vite);
  if (rolldown !== null) install(nested ? viteDir : root, "rolldown", rolldown);
  const hostDir = path.join(root, "node_modules", "@nodefony", "frontend");
  mkdirSync(hostDir, { recursive: true });
  return hostDir;
}

describe("vueSharing — versionAtLeast()", () => {
  it("compare composante par composante, pas en texte", () => {
    expect(versionAtLeast("1.4.0", "1.4.0")).to.equal(true);
    expect(versionAtLeast("1.10.0", "1.4.0")).to.equal(true);
    expect(versionAtLeast("2.0.0", "1.4.0")).to.equal(true);
    expect(versionAtLeast("1.3.9", "1.4.0")).to.equal(false);
  });

  it("une pré-version reste en deçà de sa version finale", () => {
    expect(versionAtLeast("1.4.0-rc.1", "1.4.0")).to.equal(false);
    expect(versionAtLeast("1.4.1-beta.0", "1.4.0")).to.equal(true);
  });

  it("une version illisible n'atteint rien", () => {
    expect(versionAtLeast("latest", "1.4.0")).to.equal(false);
  });
});

describe("vueSharing — judgeVueSharing()", () => {
  it("rolldown ≥ 1.4 : Vue partage", () => {
    expect(judgeVueSharing("8.4.2", "1.4.0").shared).to.equal(true);
  });

  it("rolldown 1.3 : Vue isolé, le motif nomme la version et le geste", () => {
    const verdict = judgeVueSharing("8.4.1", "1.3.4");
    expect(verdict.shared).to.equal(false);
    expect(verdict.reason).to.contain("rolldown 1.3.4");
    expect(verdict.reason).to.contain("vite 8.4.1");
    expect(verdict.reason).to.contain("monter vite");
  });

  it("rolldown introuvable : Vue isolé (défaut sûr)", () => {
    expect(judgeVueSharing(null, null).shared).to.equal(false);
  });
});

describe("vueSharing — detectVueSharing() sur une application", () => {
  it("rolldown 1.3 résolu : Vue reste isolé", async () => {
    const verdict = await detectVueSharing(app("8.4.1", "1.3.4"));
    expect(verdict.shared).to.equal(false);
    expect(verdict.reason).to.contain("rolldown 1.3.4");
  });

  it("rolldown 1.4 résolu : Vue partage", async () => {
    expect((await detectVueSharing(app("8.4.2", "1.4.0"))).shared).to.equal(
      true,
    );
  });

  it("rolldown se résout depuis VITE : l'exemplaire niché sous vite gagne", async () => {
    // Un rolldown 1.4 à la racine ne dit rien si le vite chargé embarque son
    // propre 1.3 : c'est celui-là qu'il exécute.
    const hostDir = app("8.4.1", "1.3.4", true);
    install(path.resolve(hostDir, "../../.."), "rolldown", "1.4.0");
    const verdict = await detectVueSharing(hostDir);
    expect(verdict.shared).to.equal(false);
    expect(verdict.reason).to.contain("rolldown 1.3.4");
  });

  it("vite introuvable : Vue isolé", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nf-vue-sharing-"));
    roots.push(root);
    expect((await detectVueSharing(root)).shared).to.equal(false);
  });
});
