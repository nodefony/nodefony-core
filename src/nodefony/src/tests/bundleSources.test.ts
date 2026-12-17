/**
 * UNE règle pour « cette source alimente-t-elle le `dist` de l'application ? ».
 *
 * Trois lecteurs posent la question : `doctor` (`checkFreshness`), le
 * superviseur au démarrage (`isRootDistStale`) et le watch du superviseur
 * (`isIgnoredWatchPath`). Chacun avait sa liste, et elles avaient divergé :
 * le watch ignorait `nodefony/frontend/register…Entry.ts` — du code SERVEUR,
 * importé par `index.ts` — parce que son dossier s'appelle `frontend` ;
 * l'éditer en développement ne rebâtissait rien, et le serveur gardait
 * l'ancien code pendant que `doctor` rougissait à juste titre (#1288).
 */
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { isServerSourcePath } from "../kernel/checks/bundleSources";
import { checkFreshness } from "../kernel/checks/freshness";
import {
  DEV_WATCH_PATHS,
  isIgnoredWatchPath,
  isRootDistStale,
} from "../service/dev/DevSupervisor";
import { devSupervisorPidFile } from "../service/dev/devProcess";

// Le jetable du test, le test le supprime (scripts/test/vitest/tmp-guard.ts).
const base = mkdtempSync(path.join(os.tmpdir(), "nf-bundle-sources-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

/** Une application bâtie à T+10 s, dont `rel` (écrit en `/`) date de T+1000 s. */
function appWithNewer(rel: string, files: Record<string, string> = {}): string {
  const cwd = path.join(base, `app-${n++}`);
  mkdirSync(path.join(cwd, "dist"), { recursive: true });
  for (const f of ["index.js", "index.js.map"]) {
    writeFileSync(path.join(cwd, "dist", f), "");
    utimesSync(path.join(cwd, "dist", f), 1010, 1010);
  }
  for (const [file, content] of Object.entries(files)) {
    const p = path.join(cwd, ...file.split("/"));
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
    utimesSync(p, 1000, 1000);
  }
  const p = path.join(cwd, ...rel.split("/"));
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, "export const x = 1;");
  utimesSync(p, 2000, 2000);
  return cwd;
}

/** Ce que chacun des trois lecteurs conclut d'une modification de `rel`. */
function verdicts(cwd: string, rel: string) {
  return {
    doctor: checkFreshness(cwd, process.version, null).findings.some(
      (f) => f.kind === "dist-stale",
    ),
    boot: isRootDistStale(cwd),
    watch:
      DEV_WATCH_PATHS.some((r) => rel === r || rel.startsWith(`${r}/`)) &&
      !isIgnoredWatchPath(rel, true),
  };
}

describe("les trois lecteurs rendent le MÊME verdict sur une source modifiée", () => {
  it.each([
    ["index.ts", true],
    ["env.ts", true],
    ["nodefony.config.ts", true],
    ["nodefony/controllers/HomeController.ts", true],
    // ⭐ Le cas de #1288 : du code serveur sous un dossier nommé `frontend`.
    ["nodefony/frontend/registerAppEntry.ts", true],
    ["config/legacy.ts", true],
    ["src/lib/util.ts", true],
    ["nodefony/controllers/HomeController.test.ts", false],
    ["nodefony/tests/helper.ts", false],
    ["nodefony/types/ambient.d.ts", false],
    ["nodefony/.cache/generated.ts", false],
    ["nodefony/notes.md", false],
    // Les sources CLIENT (HMR Vite) : un `frontend/` qui n'est pas sous `nodefony/`.
    ["src/mod/frontend/src/main.ts", false],
    ["frontend/src/main.ts", false],
  ])("%s → %s", (rel, feeds) => {
    const cwd = appWithNewer(rel);
    expect(verdicts(cwd, rel)).toEqual({
      doctor: feeds,
      boot: feeds,
      watch: feeds,
    });
  });

  it("le SEUL écart voulu : une unité de build imbriquée a son propre dist — le watch la rebâtit, elle ne périme pas celui de l'app", () => {
    const rel = "src/packages/pkg/index.ts";
    const cwd = appWithNewer(rel, {
      "src/packages/pkg/package.json": JSON.stringify({
        scripts: { build: "rolldown -c" },
      }),
    });
    expect(verdicts(cwd, rel)).toEqual({
      doctor: false,
      boot: false,
      watch: true,
    });
  });
});

describe("le verdict ne dépend pas du séparateur (Windows)", () => {
  it.each([
    ["nodefony/frontend/registerAppEntry.ts", true],
    ["src/mod/frontend/src/main.ts", false],
    ["nodefony/tests/helper.ts", false],
    ["src/packages/@nodefony/frontend/nodefony/src/vite.ts", true],
  ])("%s → %s", (rel, feeds) => {
    const win = rel.split("/").join(path.win32.sep);
    expect(isServerSourcePath(rel, true)).toBe(feeds);
    expect(isServerSourcePath(win, true)).toBe(feeds);
    expect(isIgnoredWatchPath(win, true)).toBe(!feeds);
  });
});

describe("doctor — un dist périmé dit le geste ET le moment (#1288)", () => {
  const stale = (pidFile?: number): string => {
    const cwd = appWithNewer("nodefony/controllers/HomeController.ts");
    if (pidFile !== undefined) {
      const file = devSupervisorPidFile(cwd);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, String(pidFile));
    }
    return cwd;
  };
  const message = (cwd: string, pid?: number | null): string => {
    const r =
      pid === undefined
        ? checkFreshness(cwd)
        : checkFreshness(cwd, process.version, pid);
    const f = r.findings.find((x) => x.kind === "dist-stale");
    expect(f).toBeDefined();
    return f?.message ?? "";
  };

  it("🔴 aucun serveur de développement : rebâtir AVANT de conclure ou de déployer", () => {
    const m = message(stale(), null);
    expect(m).toMatch(/→ `npm run build`/u);
    expect(m).toMatch(/avant de conclure ou de déployer/u);
    expect(m).toMatch(/nodefony development/u);
  });

  it("🔴 un superviseur VIVANT : son build est en cours ou a échoué — lire son terminal, pas un second build", () => {
    const m = message(stale(), process.pid);
    expect(m).toMatch(new RegExp(`pid ${process.pid}`, "u"));
    expect(m).toMatch(/en cours ou a ÉCHOUÉ/u);
    expect(m).not.toMatch(/→ `npm run build`/u);
  });

  it("le superviseur se CONSTATE par son pidfile, quand l'appelant ne le donne pas", () => {
    expect(message(stale(process.pid))).toMatch(/en cours ou a ÉCHOUÉ/u);
  });

  it("un pidfile ORPHELIN (process mort) ne compte pas", () => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    expect(message(stale(dead))).toMatch(/avant de conclure ou de déployer/u);
  });
});
