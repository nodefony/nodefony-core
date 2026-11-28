/**
 * Le verrou d'instance unique du superviseur (`SingleInstanceLock`), sur de
 * VRAIS process : ce que le pidfile d'un projet fait du PID qu'il nomme —
 * absent, mort, le nôtre, vivant mais étranger, superviseur Nodefony vivant.
 *
 * Le balayage `ps` qui précède voit tout le poste : les lignes relevées ici
 * sont celles du pidfile seulement, et chaque faux process vit HORS du projet
 * jetable, pour ne jamais être pris pour un résiduel de CE projet.
 */
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  devSupervisorPidFile,
  isPidAlive,
  waitAllDead,
} from "../service/dev/devProcess";
import { ServerPortWatch } from "../service/dev/serverPorts";
import { SingleInstanceLock } from "../service/dev/singleInstance";

const dirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const c of children.splice(0)) {
    if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
    if (c.pid !== undefined) await waitAllDead([c.pid], 5_000);
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Un process qui vit jusqu'à ce qu'on le tue ; `tag` entre dans sa ligne de commande. */
async function alive(tag: string): Promise<number> {
  const child = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)", tag],
    { cwd: os.tmpdir(), detached: true, stdio: "ignore" },
  );
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  if (child.pid === undefined) throw new Error("process sans pid");
  return child.pid;
}

/** Le PID d'un process déjà mort. */
async function dead(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  if (child.pid === undefined) throw new Error("process sans pid");
  return child.pid;
}

const PIDFILE_LINE = /pidfile|superviseur précédent/u;

function lock(previous?: number) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nf-single-instance-"));
  dirs.push(dir);
  const file = devSupervisorPidFile(dir);
  if (previous !== undefined) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, String(previous), "utf8");
  }
  const lines: [string, string][] = [];
  const instance = new SingleInstanceLock(
    dir,
    new ServerPortWatch(dir, [], () => {}),
    {
      log: (msg, color) => {
        if (PIDFILE_LINE.test(msg)) lines.push([color, msg]);
      },
      write: () => {},
    },
  );
  return { instance, file, lines };
}

const pidIn = (file: string): string => readFileSync(file, "utf8");

describe("SingleInstanceLock — prendre le verrou", () => {
  it("sans pidfile : le nôtre est posé, sans un mot", async () => {
    const { instance, file, lines } = lock();
    await instance.claim();
    expect(pidIn(file)).to.equal(String(process.pid));
    expect(lines).to.deep.equal([]);
  });

  it("pidfile d'un process mort : écrasé, sans un mot", async () => {
    const { instance, file, lines } = lock(await dead());
    await instance.claim();
    expect(pidIn(file)).to.equal(String(process.pid));
    expect(lines).to.deep.equal([]);
  });

  it("pidfile illisible : écrasé", async () => {
    const { instance, file } = lock();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "pas un pid", "utf8");
    await instance.claim();
    expect(pidIn(file)).to.equal(String(process.pid));
  });

  it("pidfile qui nous nomme déjà : rien à faire", async () => {
    const { instance, file, lines } = lock(process.pid);
    await instance.claim();
    expect(pidIn(file)).to.equal(String(process.pid));
    expect(lines).to.deep.equal([]);
  });

  // Sous Windows, toute image `node` compte comme un superviseur
  // (`#isNodefonySupervisor`) : le cas « vivant mais étranger » n'y existe pas
  // pour un process node.
  it.skipIf(process.platform === "win32")(
    "pidfile d'un process vivant SANS lien avec Nodefony : épargné, et dit",
    async () => {
      const pid = await alive("an-unrelated-tool");
      const { instance, file, lines } = lock(pid);
      await instance.claim();
      expect(isPidAlive(pid)).to.equal(true);
      expect(lines).to.deep.equal([
        [
          "yellow",
          `pid ${pid} du pidfile encore vivant mais non confirmé Nodefony — épargné ; ` +
            "s'il s'agit d'un superviseur résiduel : `nodefony stop`",
        ],
      ]);
      expect(pidIn(file)).to.equal(String(process.pid));
    },
  );

  it("pidfile d'un superviseur Nodefony vivant : arrêté avant de démarrer", async () => {
    const pid = await alive("nodefony-dev-supervisor-test");
    const { instance, file, lines } = lock(pid);
    await instance.claim();
    expect(await waitAllDead([pid], 5_000)).to.deep.equal([]);
    expect(lines).to.deep.equal([
      [
        "yellow",
        `superviseur précédent encore actif (pid ${pid}) — arrêt avant démarrage`,
      ],
    ]);
    expect(pidIn(file)).to.equal(String(process.pid));
  }, 15_000);
});

describe("SingleInstanceLock — rendre le verrou", () => {
  it("retire le pidfile qui nous nomme", async () => {
    const { instance, file } = lock();
    await instance.claim();
    instance.release();
    expect(existsSync(file)).to.equal(false);
  });

  it("garde le pidfile d'un AUTRE superviseur", () => {
    const { instance, file } = lock(process.pid + 1);
    instance.release();
    expect(pidIn(file)).to.equal(String(process.pid + 1));
  });

  it("sans pidfile : sans erreur, et deux fois de suite", () => {
    const { instance } = lock();
    instance.release();
    instance.release();
  });
});
