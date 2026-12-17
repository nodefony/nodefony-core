import path from "node:path";
import { describe, expect, it } from "vitest";
import { alignRootWithLoader, rebaseOnto } from "../kernel/pathForm";

// Décor Windows rejoué ailleurs : grammaire `path.win32`, et la forme canonique
// injectée — celle que `realpathSync.native` rend sur un poste de forge.
const LONG = "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\app";
const SHORT = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\app";
const developShortName = (target: string): string =>
  target.replace("RUNNER~1", "runneradmin");
const harnessIn = (root: string): string =>
  path.win32.join(
    root,
    "node_modules",
    "@nodefony",
    "framework",
    "dist",
    "nodefony",
    "testing",
    "index.js",
  );

describe("alignRootWithLoader — la racine suit la forme du chargeur", () => {
  it("Windows : racine en nom court 8.3, framework chargé en forme longue → forme longue", () => {
    expect(
      alignRootWithLoader(SHORT, harnessIn(LONG), path.win32, developShortName),
    ).toBe(LONG);
  });

  it("Windows : framework chargé en nom court → la racine garde le nom court", () => {
    expect(
      alignRootWithLoader(LONG, harnessIn(SHORT), path.win32, developShortName),
    ).toBe(SHORT);
  });

  it("POSIX : racine derrière un lien (/var → /private/var) → forme résolue du chargeur", () => {
    const resolve = (target: string): string =>
      target.replace(/^\/var\//, "/private/var/");
    const anchor = path.posix.join(
      "/private/var/t/app",
      "node_modules/@nodefony/framework/dist/nodefony/testing/index.js",
    );
    expect(alignRootWithLoader("/var/t/app", anchor, path.posix, resolve)).toBe(
      "/private/var/t/app",
    );
  });

  it("framework lié HORS de l'application (dépôt du framework) → racine inchangée", () => {
    const anchor =
      "/repo/src/packages/@nodefony/framework/nodefony/testing/index.ts";
    expect(
      alignRootWithLoader("/repo/tmp/app", anchor, path.posix, (t) => t),
    ).toBe("/repo/tmp/app");
  });

  it("chemin illisible → racine inchangée, jamais une exception", () => {
    const boom = (): string => {
      throw new Error("ENOENT");
    };
    expect(alignRootWithLoader(SHORT, harnessIn(LONG), path.win32, boom)).toBe(
      SHORT,
    );
  });
});

describe("rebaseOnto — une entrée résolue suit la forme de la racine", () => {
  it("Windows : lien de workspace écrit en nom court 8.3, racine en forme longue → forme longue", () => {
    const target = path.win32.join(
      SHORT,
      "modules",
      "blog",
      "dist",
      "index.js",
    );
    expect(rebaseOnto(target, LONG, path.win32, developShortName)).toBe(
      path.win32.join(LONG, "modules", "blog", "dist", "index.js"),
    );
  });

  it("une entrée HORS de la racine (framework lié ailleurs) reste inchangée", () => {
    expect(
      rebaseOnto(
        "/repo/src/packages/x/dist/index.js",
        "/tmp/app",
        path.posix,
        (t) => t,
      ),
    ).toBe("/repo/src/packages/x/dist/index.js");
  });

  it("chemin illisible → entrée inchangée, jamais une exception", () => {
    const boom = (): string => {
      throw new Error("ENOENT");
    };
    const target = path.win32.join(SHORT, "a.js");
    expect(rebaseOnto(target, LONG, path.win32, boom)).toBe(target);
  });
});
