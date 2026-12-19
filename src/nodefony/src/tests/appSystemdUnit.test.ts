import { afterAll, assert, describe, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { version } from "../../package.json";
import { IMAGE_NODEFONY_BIN } from "../cli/nodefonyBin";
import { runScaffold } from "../cli/scaffold/engine";

/**
 * #1337 — l'unité systemd que `create app` pose dans `deploy/systemd/<app>.service`.
 * Ce test lit le TEXTE rendu ; ce qu'il ne peut pas voir (l'unité acceptée et
 * exécutée par un vrai systemd) est prouvé par le banc
 * `.claude/skills/nodefony-devkit-bench/scripts/verify-systemd-unit.mjs`.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nf-systemd-unit-"));
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

/** Rend l'application et rend le texte de son unité. */
const renderUnit = (name: string, preset: string): string => {
  const dest = path.join(tmp, `${name}-${preset}`);
  runScaffold(
    {
      type: "app",
      answers: { name, preset, database: "sqlite", packageManager: "npm" },
      dir: dest,
      force: false,
    },
    version,
  );
  return fs.readFileSync(
    path.join(dest, "deploy", "systemd", `${name}.service`),
    "utf8",
  );
};

/** Les directives ACTIVES (hors commentaires), ligne entière. */
const directives = (unit: string): string[] =>
  unit
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));

describe("unité systemd d'application", () => {
  const complete = renderUnit("shop", "complete");
  const minimal = renderUnit("shop", "minimal");

  it("porte le nom de l'application, et le contrat de l'image", () => {
    const d = directives(complete);
    for (const line of [
      "User=shop",
      "Group=shop",
      "WorkingDirectory=/opt/shop",
      "Environment=NODE_ENV=production",
      "EnvironmentFile=-/etc/shop.env",
      `ExecStart=node ${IMAGE_NODEFONY_BIN} production`,
      "ReadWritePaths=/opt/shop/var /opt/shop/tmp",
      "ProtectSystem=strict",
      "NoNewPrivileges=yes",
      "CapabilityBoundingSet=",
      "RestartPreventExitStatus=78",
      "SyslogIdentifier=shop",
    ]) {
      assert.include(d, line);
    }
    assert.notInclude(complete, "<%");
  });

  it("migre avant de démarrer seulement quand l'application a des migrations", () => {
    const migrate = `ExecStartPre=node ${IMAGE_NODEFONY_BIN} orm:migrate`;
    assert.include(directives(complete), migrate);
    assert.notInclude(directives(minimal), migrate);
  });

  it("n'active jamais ce qui casse Node ou ouvre un privilège", () => {
    const d = directives(complete);
    // Le compilateur à la volée de V8 écrit puis exécute du code machine.
    assert.notInclude(d, "MemoryDenyWriteExecute=yes");
    assert.isFalse(d.some((l) => l.startsWith("AmbientCapabilities=")));
    assert.isFalse(d.some((l) => l.startsWith("Environment=LD_PRELOAD")));
  });

  it("laisse à l'arrêt gracieux plus que le délai de drain du serveur", () => {
    const timeout = Number(
      /^TimeoutStopSec=(\d+)$/mu.exec(complete)?.[1] ?? Number.NaN,
    );
    // Le défaut vit dans le schéma de @nodefony/http, que le cœur n'importe pas :
    // il se relit ici, faute de quoi les deux délais divergeraient en silence.
    const httpConfig = fs.readFileSync(
      path.join(
        repoRoot,
        "src/packages/@nodefony/http/nodefony/config/config.ts",
      ),
      "utf8",
    );
    const drain = Number(
      /shutdownTimeout: z[\s\S]*?\.default\((\d+)\)/u.exec(httpConfig)?.[1] ??
        Number.NaN,
    );
    assert.isAbove(drain, 0);
    assert.isAbove(timeout * 1000, drain * 2);
  });
});
