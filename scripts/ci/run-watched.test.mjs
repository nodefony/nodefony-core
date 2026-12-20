/**
 * Le lanceur de la forge rend la main quand la commande finit, même si un
 * descendant détaché garde sa sortie ouverte — et il nomme ce descendant.
 *
 * Le cas réel est reproduit : un script qui lance un petit-enfant DÉTACHÉ
 * héritant de sa sortie, puis se termine. Sans le lanceur, qui attend ce tuyau
 * attend le petit-enfant — c'est le job Windows figé jusqu'à son plafond.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  parseElapsed,
  parseProcessTable,
  runWatched,
  selectSuspects,
} from "./run-watched.mjs";

const LAUNCHER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "run-watched.mjs",
);

describe("parseProcessTable — la table du système, deux grammaires", () => {
  it("Windows : le JSON de Get-CimInstance, tableau ou objet seul, deux formats de date", () => {
    const many = JSON.stringify([
      {
        ProcessId: 10,
        ParentProcessId: 1,
        Name: "node.exe",
        CommandLine: "node a.js",
        CreationDate: "/Date(1000)/",
      },
      {
        ProcessId: 11,
        ParentProcessId: 10,
        Name: "turbo.exe",
        CommandLine: null,
        CreationDate: "1970-01-01T00:00:02.000Z",
      },
    ]);
    expect(parseProcessTable("win32", many, 0)).toEqual([
      { pid: 10, ppid: 1, startedAt: 1000, command: "node a.js" },
      { pid: 11, ppid: 10, startedAt: 2000, command: "turbo.exe" },
    ]);
    const one = JSON.stringify({
      ProcessId: 5,
      ParentProcessId: 4,
      Name: "x",
      CommandLine: "x --y",
      CreationDate: "/Date(7)/",
    });
    expect(parseProcessTable("win32", one, 0)).toEqual([
      { pid: 5, ppid: 4, startedAt: 7, command: "x --y" },
    ]);
  });

  it("POSIX : la sortie de ps, âge relu en date, arguments avec espaces conservés", () => {
    const raw =
      "  10     1 1-02:03:04 node /a b/c.js --x\n  11    10    00:05 sh -c npm run build\n\n";
    const now = 10_000_000;
    expect(parseProcessTable("linux", raw, now)).toEqual([
      {
        pid: 10,
        ppid: 1,
        startedAt: now - 93784 * 1000,
        command: "node /a b/c.js --x",
      },
      {
        pid: 11,
        ppid: 10,
        startedAt: now - 5000,
        command: "sh -c npm run build",
      },
    ]);
  });

  it("etime : les trois formes de ps", () => {
    expect(parseElapsed("00:05")).toBe(5);
    expect(parseElapsed("01:02:03")).toBe(3723);
    expect(parseElapsed("2-00:00:01")).toBe(172801);
    expect(parseElapsed("n/a")).toBeNaN();
  });
});

describe("selectSuspects — descendants vivants, et TOUT process détaché né pendant l'étape", () => {
  const since = 100_000;
  const rows = [
    { pid: 1, ppid: 0, startedAt: 0, command: "init" },
    // le shell de l'étape : né dans la marge d'horloge, ancêtre du lanceur
    { pid: 40, ppid: 1, startedAt: since - 500, command: "bash -e step.sh" },
    { pid: 50, ppid: 40, startedAt: since, command: "node run-watched.mjs" },
    // l'inventaire lui-même, lancé par le lanceur
    { pid: 60, ppid: 50, startedAt: since + 9000, command: "ps -eo pid=" },
    { pid: 100, ppid: 50, startedAt: since + 10, command: "sh -c npm test" },
    { pid: 101, ppid: 100, startedAt: since + 20, command: "turbo run test" },
    // né pendant l'étape, rattaché à init : c'est lui qui tient le tuyau
    {
      pid: 200,
      ppid: 1,
      startedAt: since + 5000,
      command: "node dist/server.js",
    },
    // binaire natif détaché : le filtre de NOM d'hier le taisait
    {
      pid: 201,
      ppid: 1,
      startedAt: since + 5000,
      command: "esbuild.exe --service",
    },
    // détaché, mais né AVANT l'étape : un autre process de la machine
    { pid: 300, ppid: 1, startedAt: since - 60_000, command: "node autre.js" },
  ];

  it("garde l'arbre de la commande et tout détaché de l'étape, écarte le lanceur, ses ancêtres et son inventaire", () => {
    const got = selectSuspects(rows, 100, 50, since);
    expect(got.map((s) => s.pid)).toEqual([100, 101, 200, 201]);
    expect(got.find((s) => s.pid === 201)?.detached).toBe(true);
    expect(got.find((s) => s.pid === 101)?.detached).toBe(false);
  });
});

describe("selectSuspects — un numéro de processus RÉUTILISÉ (Windows) n'apporte pas tout le système", () => {
  // La table réelle de la CI de #842 : la commande a reçu le pid 708, que
  // csrss.exe et wininit.exe portent encore comme parent (mort au démarrage
  // de la machine). Ils sont nés des heures AVANT la commande.
  const since = 3_600_000;
  const rows = [
    { pid: 50, ppid: 4, startedAt: since, command: "node run-watched.mjs" },
    { pid: 708, ppid: 50, startedAt: since + 10, command: "node -e step" },
    {
      pid: 730,
      ppid: 708,
      startedAt: since + 20,
      command: "node -e setTimeout",
    },
    { pid: 720, ppid: 708, startedAt: 1000, command: "csrss.exe" },
    { pid: 844, ppid: 708, startedAt: 1200, command: "wininit.exe" },
    { pid: 936, ppid: 844, startedAt: 1500, command: "services.exe" },
  ];

  it("ne garde que l'arbre de la commande : les processus nés avant leur parent présumé en sont écartés", () => {
    expect(selectSuspects(rows, 708, 50, since).map((s) => s.pid)).toEqual([
      708, 730,
    ]);
  });

  it("un enfant né dans la marge d'horloge de son parent reste dans l'arbre", () => {
    const close = [
      ...rows,
      {
        pid: 731,
        ppid: 708,
        startedAt: since + 10 - 500,
        command: "node -e tôt",
      },
    ];
    expect(selectSuspects(close, 708, 50, since).map((s) => s.pid)).toContain(
      731,
    );
  });

  it("la commande a déjà fini (absente de la table) : le système né avant le lanceur reste écarté", () => {
    // Le rapport de fin se lit APRÈS l'`exit` de la commande : sa ligne n'est
    // plus dans la table. Vécu en CI (#1364) : sans parent à comparer, csrss,
    // wininit et leurs descendants entraient dans l'arbre, et l'orphelin
    // passait sous le plafond d'affichage.
    const dead = rows.filter((r) => r.pid !== 708);
    expect(selectSuspects(dead, 708, 50, since).map((s) => s.pid)).toEqual([
      730,
    ]);
  });
});

describe("runWatched — le mécanisme réel", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-watched-"));
  const fixture = path.join(dir, "leaves-orphan.mjs");
  let orphanPid = 0;
  // Le script lance un petit-enfant DÉTACHÉ qui HÉRITE de sa sortie et vit
  // 120 s, annonce son pid, puis se termine tout de suite.
  fs.writeFileSync(
    fixture,
    [
      'import { spawn } from "node:child_process";',
      'const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { detached: true, stdio: "inherit" });',
      "c.unref();",
      'console.log("ORPHAN_PID=" + c.pid);',
    ].join("\n"),
  );

  afterAll(() => {
    try {
      if (orphanPid) process.kill(orphanPid);
    } catch {
      // déjà mort
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("rend la main en quelques secondes, avec le code de la commande, et nomme l'orphelin", async () => {
    const started = Date.now();
    const { code, out, err } = await new Promise((resolve) => {
      const p = spawn(
        process.execPath,
        [LAUNCHER, "--", "node", JSON.stringify(fixture)],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let o = "";
      let e = "";
      p.stdout.on("data", (c) => (o += c));
      p.stderr.on("data", (c) => (e += c));
      p.on("close", (status) => resolve({ code: status, out: o, err: e }));
    });
    orphanPid = Number(/ORPHAN_PID=(\d+)/u.exec(out)?.[1] ?? 0);
    const elapsed = Date.now() - started;
    expect(code).toBe(0);
    expect(orphanPid).toBeGreaterThan(0);
    // 120 s d'orphelin : l'attendre dépasserait la borne ET le délai du
    // test. La borne garde un écart ×2 — sous Windows, la lecture de la table
    // des processus a coûté plus de 15 s sur une machine de CI chargée.
    expect(elapsed).toBeLessThan(60000);
    expect(err).toContain("un descendant garde sa sortie ouverte");
    expect(err).toContain(`DÉTACHÉ pid ${orphanPid}`);
  }, 90000);

  it("une commande muette au-delà de --idle : l'inventaire la nomme, sans l'interrompre", async () => {
    const { code, err } = await new Promise((resolve) => {
      const p = spawn(
        process.execPath,
        [
          LAUNCHER,
          "--idle",
          "1",
          "node",
          "-e",
          JSON.stringify("setTimeout(() => process.exit(0), 8000)"),
        ],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      let e = "";
      p.stderr.on("data", (c) => (e += c));
      p.on("close", (status) => resolve({ code: status, err: e }));
    });
    expect(code).toBe(0);
    expect(err).toContain("aucune sortie depuis 1 s");
    expect(err).toMatch(/pid \d+ ← \d+ : .*setTimeout/u);
  }, 30000);

  it("la commande finit PENDANT la lecture de la table : la raison et l'inventaire sont écrits quand même", async () => {
    // La table met plus de temps à venir que la commande à finir — le cas d'une
    // machine Windows froide, où `Get-CimInstance` prend plusieurs secondes.
    const readTable = () =>
      new Promise((resolve) => setTimeout(() => resolve({ rows: [] }), 1500));
    const written = [];
    const spy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });
    let code;
    try {
      code = await runWatched(
        ["node", "-e", JSON.stringify("setTimeout(() => {}, 600)")],
        { idleSeconds: 0.1, pollMs: 50, readTable },
      );
    } finally {
      spy.mockRestore();
    }
    const err = written.join("");
    expect(code).toBe(0);
    expect(err).toContain("aucune sortie depuis 0.1 s");
    expect(err).toContain("aucun descendant ni process détaché");
  }, 20000);

  it("transmet le code de sortie d'une commande en échec", async () => {
    const code = await new Promise((resolve) => {
      const p = spawn(
        process.execPath,
        [LAUNCHER, "node", "-e", JSON.stringify("process.exit(3)")],
        { stdio: "ignore" },
      );
      p.on("close", resolve);
    });
    expect(code).toBe(3);
  }, 20000);
});
