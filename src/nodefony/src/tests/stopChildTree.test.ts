/**
 * Arrêt d'un exemplaire jetable : N'arrête QUE son arbre, et dit comment.
 * Un arrêt gracieux laisse tourner les crochets de sortie (profil
 * `--cpu-prof`) ; un arrêt forcé les coupe. Process RÉELS : c'est l'enfant
 * qui dit s'il a vu son `SIGTERM`.
 */
import { describe, it, afterAll } from "vitest";
import { expect } from "chai";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stopChildTree, stopPidTree } from "../testing/stopChildTree";
import { stopRunningApp } from "../testing/index";
import {
  isPidAlive,
  readRuntimeState,
  writeRuntimeState,
} from "../service/dev/devProcess";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-stop-tree-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// Windows : aucun arrêt gracieux d'arbre — le verdict attendu est `forced`.
const posix = process.platform !== "win32";

/**
 * Enfant chef de son groupe. `onTerm` : écrit le témoin puis sort sur
 * `SIGTERM` ; `ignore` : reste sourd au `SIGTERM`.
 */
async function child(
  name: string,
  mode: "onTerm" | "ignore",
): Promise<{ proc: ChildProcess; marker: string }> {
  const marker = path.join(dir, `${name}.done`);
  const body =
    mode === "onTerm"
      ? `process.on("SIGTERM", () => { process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(marker)}, "ok"); process.exit(0); });`
      : `process.on("SIGTERM", () => undefined);`;
  const proc = spawn(
    process.execPath,
    ["-e", `${body} setInterval(() => undefined, 1000); console.log("ready");`],
    { detached: posix, stdio: ["ignore", "pipe", "ignore"] },
  );
  if (proc.stdout === null) throw new Error("stdout absent");
  await once(proc.stdout, "data");
  return { proc, marker };
}

describe("stopChildTree — arrêter l'exemplaire, et lui seul", () => {
  it("graceful : SIGTERM, l'enfant sort de lui-même et son crochet de sortie a tourné", async () => {
    const { proc, marker } = await child("graceful", "onTerm");
    const outcome = await stopChildTree(proc, { graceful: true });
    expect(outcome).to.equal(posix ? "graceful" : "forced");
    expect(fs.existsSync(marker)).to.equal(posix);
  });

  it("par défaut : SIGKILL d'emblée, aucun crochet de sortie", async () => {
    const { proc, marker } = await child("forced", "onTerm");
    expect(await stopChildTree(proc)).to.equal("forced");
    expect(fs.existsSync(marker)).to.equal(false);
  });

  it("sourd au SIGTERM : forcé après le délai de grâce, la main revient", async () => {
    const { proc } = await child("deaf", "ignore");
    expect(
      await stopChildTree(proc, { graceful: true, graceMs: 200 }),
    ).to.equal("forced");
    expect(proc.signalCode ?? proc.exitCode).to.not.equal(null);
  });

  it("plateforme sans arrêt gracieux d'arbre (verdict `forced-tree`) : rendu `forced`, jamais `graceful`", async () => {
    // Verdict Windows INJECTÉ : le programme de kill d'arbre force toujours.
    const { proc, marker } = await child("windows", "onTerm");
    const outcome = await stopChildTree(proc, { graceful: true }, (pid) => {
      process.kill(pid, "SIGKILL");
      return "forced-tree";
    });
    expect(outcome).to.equal("forced");
    expect(fs.existsSync(marker)).to.equal(false);
  });

  it("par pid seul (lancé par un autre process) : même verdict", async () => {
    const { proc, marker } = await child("by-pid", "onTerm");
    expect(await stopPidTree(proc.pid ?? 0, { graceful: true })).to.equal(
      posix ? "graceful" : "forced",
    );
    expect(isPidAlive(proc.pid ?? 0)).to.equal(false);
    expect(fs.existsSync(marker)).to.equal(posix);
    expect(await stopPidTree(proc.pid ?? 0)).to.equal("already-exited");
  });

  it("stopRunningApp : arrête le serveur de la suite, JAMAIS celui du développement (#1339)", async () => {
    const root = fs.mkdtempSync(path.join(dir, "app-"));
    const dev = await child("dev", "onTerm");
    const e2e = await child("e2e", "onTerm");
    // Le serveur de dev publie à l'emplacement par défaut…
    writeRuntimeState(root, { pid: dev.proc.pid ?? 0, ports: [5151] });
    const saved = process.env.NF_RUNTIME_STATE_DIR;
    // …celui de la suite dans SON dossier, que l'environnement désigne.
    process.env.NF_RUNTIME_STATE_DIR = "e2e-state";
    try {
      writeRuntimeState(root, { pid: e2e.proc.pid ?? 0, ports: [6000] });
      expect(await stopRunningApp(root)).to.equal(
        posix ? "graceful" : "forced",
      );
      expect(isPidAlive(e2e.proc.pid ?? 0)).to.equal(false);
      expect(readRuntimeState(root)).to.equal(null);
      // Rien de publié : rien à arrêter, et aucune erreur.
      expect(await stopRunningApp(root)).to.equal("already-exited");
    } finally {
      if (saved === undefined) delete process.env.NF_RUNTIME_STATE_DIR;
      else process.env.NF_RUNTIME_STATE_DIR = saved;
    }
    expect(isPidAlive(dev.proc.pid ?? 0)).to.equal(true);
    expect(readRuntimeState(root)?.ports).to.deep.equal([5151]);
    await stopChildTree(dev.proc);
  });

  it("déjà sorti : constaté, sans attendre un `exit` passé", async () => {
    const { proc } = await child("gone", "onTerm");
    proc.kill("SIGKILL");
    await once(proc, "exit");
    expect(await stopChildTree(proc, { graceful: true })).to.equal(
      "already-exited",
    );
  });
});
