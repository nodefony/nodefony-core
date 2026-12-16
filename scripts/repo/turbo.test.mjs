/**
 * Le lanceur turbo rend la main quand turbo a affiché son bilan mais ne se
 * termine pas (#479) — avec le code que le bilan annonce — et ne tue jamais un
 * turbo qui n'a pas encore fini.
 *
 * Le gel est reproduit par un faux turbo : un script node qui imprime un bilan,
 * puis reste en vie, sans enfant, comme `turbo.exe` dans les journaux de la forge.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runTurbo, withOutputLogs } from "./turbo.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-turbo-guard-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Écrit un faux turbo : `body` reçoit ses arguments dans `argv`. */
function fakeTurbo(name, body) {
  const file = path.join(dir, `${name}.mjs`);
  fs.writeFileSync(file, `const argv = process.argv.slice(2);\n${body}\n`);
  return [process.execPath, file];
}

const GREEN =
  "console.log('\\x1b[1m Tasks:    \\x1b[32m3 successful\\x1b[0m, 3 total');" +
  "console.log('  Time:    1s');";
const RED =
  "console.log(' Tasks:    2 successful, 3 total');" +
  "console.log('Failed:    a#build');";
const HANG = "setInterval(() => {}, 1000);";
const LOG =
  "console.error('2026-10-08T07:12:49.887+0200 [DEBUG] turborepo_run: visitor completed, calculating exit code');";

// La règle elle-même (bilan, journal détaillé, verdict) s'éprouve dans le
// produit, horloge simulée : `src/nodefony/src/tests/turboFreeze.test.ts`.
// Ici : le lanceur qui l'emploie, sur un vrai process.
describe("runTurbo sous garde — le gel après bilan", () => {
  it("bilan vert puis gel : arbre arrêté, code 0 rendu", async () => {
    const t0 = Date.now();
    const code = await runTurbo(["run", "build"], {
      guarded: true,
      command: fakeTurbo("green-hang", `${LOG}${GREEN}${HANG}`),
      graceSeconds: 1,
    });
    expect(code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(10_000);
  }, 15_000);

  it("bilan rouge puis gel : code 1 rendu — un échec ne devient jamais un vert", async () => {
    const code = await runTurbo(["run", "build"], {
      guarded: true,
      command: fakeTurbo("red-hang", `${RED}${HANG}`),
      graceSeconds: 1,
    });
    expect(code).toBe(1);
  }, 15_000);

  it("sans bilan, un turbo muet n'est JAMAIS tué : son propre code est rendu", async () => {
    const code = await runTurbo(["run", "build"], {
      guarded: true,
      // Muet 2,5 s, au-delà du délai de grâce, puis sortie avec un code propre.
      command: fakeTurbo("slow", "setTimeout(() => process.exit(7), 2500);"),
      graceSeconds: 1,
    });
    expect(code).toBe(7);
  }, 15_000);

  it("turbo qui sort de lui-même : son code, pas celui du bilan", async () => {
    const code = await runTurbo(["run", "build"], {
      guarded: true,
      command: fakeTurbo("green-exit-2", `${GREEN}process.exitCode = 2;`),
      graceSeconds: 1,
    });
    expect(code).toBe(2);
  }, 15_000);

  it("passe --verbosity AVANT la sous-commande, jamais après un `--`", async () => {
    const out = path.join(dir, "argv.json");
    await runTurbo(["run", "test", "--", "--foo"], {
      guarded: true,
      command: fakeTurbo(
        "argv",
        `(await import("node:fs")).default.writeFileSync(${JSON.stringify(out)}, JSON.stringify(argv));`,
      ),
      graceSeconds: 1,
    });
    expect(JSON.parse(fs.readFileSync(out, "utf8"))).toEqual([
      "--verbosity=2",
      "run",
      "test",
      "--",
      "--foo",
    ]);
  }, 15_000);
});

describe("runTurbo hors garde — transparent", () => {
  it("rend le code de turbo et ne touche pas à ses arguments", async () => {
    const out = path.join(dir, "argv-plain.json");
    const code = await runTurbo(["run", "build"], {
      guarded: false,
      outputLogs: null,
      command: fakeTurbo(
        "plain",
        `(await import("node:fs")).default.writeFileSync(${JSON.stringify(out)}, JSON.stringify(argv)); process.exitCode = 3;`,
      ),
    });
    expect(code).toBe(3);
    expect(JSON.parse(fs.readFileSync(out, "utf8"))).toEqual(["run", "build"]);
  }, 15_000);
});

describe("NF_TURBO_OUTPUT_LOGS — la sortie de turbo choisie par l'appelant", () => {
  it("ajoute --output-logs AVANT un `--`, jamais après (ce qui suit part aux tâches)", () => {
    expect(withOutputLogs(["run", "build"], "errors-only")).toEqual([
      "run",
      "build",
      "--output-logs=errors-only",
    ]);
    expect(withOutputLogs(["run", "test", "--", "-u"], "errors-only")).toEqual([
      "run",
      "test",
      "--output-logs=errors-only",
      "--",
      "-u",
    ]);
  });

  it("sans mode, ou mode déjà choisi par l'appelant : arguments intacts", () => {
    expect(withOutputLogs(["run", "build"], undefined)).toEqual([
      "run",
      "build",
    ]);
    expect(withOutputLogs(["run", "build"], "")).toEqual(["run", "build"]);
    const own = ["run", "build", "--output-logs=full"];
    expect(withOutputLogs(own, "errors-only")).toEqual(own);
  });

  it("runTurbo le transmet à turbo", async () => {
    const out = path.join(dir, "argv-logs.json");
    await runTurbo(["run", "build"], {
      guarded: false,
      outputLogs: "errors-only",
      command: fakeTurbo(
        "logs",
        `(await import("node:fs")).default.writeFileSync(${JSON.stringify(out)}, JSON.stringify(argv));`,
      ),
    });
    expect(JSON.parse(fs.readFileSync(out, "utf8"))).toEqual([
      "run",
      "build",
      "--output-logs=errors-only",
    ]);
  }, 15_000);
});
