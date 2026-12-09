/**
 * Les services portés dans le superviseur RÉEL (ADR-0030 §D3, §D7) : un vrai
 * `DevSupervisor`, lancé dans un dossier jetable sur des ports libres, relance
 * le banc en faux serveur (`fixtures/held/supervisor.mjs`), reçoit son plan,
 * fait tourner l'hôte de fixture — puis s'arrête par ses vrais signaux.
 *
 * Sans danger pour un `nodefony development` en cours : le balayage du
 * superviseur ne touche que les process de SON dossier, et un process dont le
 * dossier est inconnu est classé étranger (`splitByProject`).
 *
 * L'hôte `ignore-stop` est le témoin : à la perte de son canal, il se fige
 * dans son `stop` et SURVIT. S'il est mort après la sortie du superviseur,
 * c'est que le superviseur l'a arrêté — personne d'autre ne l'aurait fait.
 *
 * Ses builds aussi (#971) : sans `dist/`, le superviseur lance le faux
 * `rolldown` du projet (`fixtures/fakeBuildTools.ts`) avant tout serveur — le
 * câblage du superviseur vers `DevBuilder` s'éprouve sur le vrai chemin.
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
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEV_CHANNEL,
  type IDevHeldPlan,
  type IHeldServiceDeclaration,
} from "../service/dev/devChannel";
import {
  isPidAlive,
  signalChildTree,
  signalExitedGroup,
  spawnsAsGroupLeader,
  waitAllDead,
} from "../service/dev/devProcess";
import { DUPLICATE_SIGNAL_WINDOW_MS } from "../service/dev/shutdownSignals";
import {
  type FakeBuildMode,
  installFakeBuildTools,
} from "./fixtures/fakeBuildTools";
import { HELD_HOST_CWD } from "./fixtures/held/hostCwd";

const HELD_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "held",
);
const HOST = path.join(HELD_DIR, "host.mjs");
const BENCH = path.join(HELD_DIR, "supervisor.mjs");
/** Parent en rendu terminal : la sortie du serveur passe par des tubes (#908). */
const PIPE_PARENT = path.join(HELD_DIR, "pipe-parent.mjs");
const TSX = pathToFileURL(
  createRequire(import.meta.url).resolve("tsx/esm"),
).href;

/** Les PID à abattre en fin de test, quoi qu'il arrive. */
const pids = new Set<number>();
const dirs: string[] = [];
/** Les superviseurs lancés : le test en tient la POIGNÉE, seule voie sûre pour les tuer. */
const supervisors: ChildProcess[] = [];

/** Le pid écrit dans `file`, s'il est un entier strictement positif — sinon `null`. */
function readPid(file: string): number | null {
  if (!existsSync(file)) return null;
  const pid = Number(readFileSync(file, "utf8"));
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

afterEach(async () => {
  // Le superviseur se tue par SA poignée (`signalChildTree`) : vivant, sous
  // Windows `taskkill /T` emporte avec lui serveur, hôtes et build, rattachés.
  // L'hôte, le serveur et le build ont écrit leur PID dans le projet jetable :
  // ces numéros ne se signalent jamais SEULS — morts, Windows les a peut-être
  // déjà redonnés, et le signal abattait un process étranger (le process de
  // travail vitest d'une autre suite, #1067). Seul leur GROUPE POSIX est visé,
  // puis ils se SONDENT pour attendre la mort avant de supprimer le dossier
  // (axiome 7).
  for (const s of supervisors.splice(0)) signalChildTree(s, "SIGKILL");
  for (const d of dirs) {
    for (const name of ["host.pid", "buildpid", "grandchild"]) {
      const pid = readPid(path.join(d, name));
      if (pid !== null) pids.add(pid);
    }
  }
  // POSIX : serveur, hôtes et build sont chacun chef de SON groupe, que la mort
  // du superviseur n'atteint pas. `signalExitedGroup` vise le GROUPE, jamais le
  // PID seul — un numéro de groupe ne se redonne pas tant qu'un membre vit.
  // Sous Windows il n'envoie rien : le groupe n'existe pas.
  for (const pid of pids) if (pid > 0) signalExitedGroup(pid, "SIGKILL");
  // `kill` rend la main avant que le process ne soit parti, et un dossier qui
  // reste son répertoire courant refuse la suppression (`EPERM`, vu sur la
  // forge). Les réessais ne sont qu'une ceinture.
  await waitAllDead(
    [...pids].filter((pid) => pid > 0),
    5_000,
  );
  pids.clear();
  for (const d of dirs.splice(0)) {
    rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/** Deux ports libres, constatés par une écoute éphémère. */
async function freePorts(): Promise<number[]> {
  const one = (): Promise<number> =>
    new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        server.close(() => resolve(port));
      });
    });
  return [await one(), await one()];
}

/**
 * Un projet autonome déjà construit : le superviseur ne lance aucun build.
 * Avec `build`, il n'a PAS de `dist/` : le superviseur lance le faux
 * `rolldown` du projet, dans ce mode, avant tout serveur.
 */
function makeProject(build?: FakeBuildMode): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nf-held-sup-"));
  dirs.push(dir);
  if (build !== undefined) {
    installFakeBuildTools(dir);
    writeFileSync(path.join(dir, "package.json"), '{"name":"app"}');
    writeFileSync(path.join(dir, "mode"), build);
    return dir;
  }
  mkdirSync(path.join(dir, "dist"));
  writeFileSync(path.join(dir, "dist", "index.js"), "export {};\n");
  writeFileSync(path.join(dir, "dist", "index.js.map"), "{}\n");
  return dir;
}

function plan(
  stopGraceMs: number,
  pidFile: string,
  mode = "ignore-stop",
): IDevHeldPlan {
  const service: IHeldServiceDeclaration = {
    key: "vite:bench",
    module: HOST,
    fingerprint: "f1",
    spec: { mode, pidFile },
    cwd: HELD_HOST_CWD,
    env: {},
    tuning: { startupTimeoutMs: 10_000, maxRestarts: 0, stopGraceMs },
  };
  return {
    channel: DEV_CHANNEL,
    type: "held-plan",
    id: 1,
    owner: "frontend",
    services: [service],
  };
}

interface IBenchEvent {
  type: string;
  /** Le serveur (PID) qui a reçu ou émis l'évènement. */
  from: number;
  pid?: number;
  accepted?: boolean;
  status?: { key: string; state: string; pid: number | null };
  /** Évènement `server` : le verdict du build de démarrage reçu, ou `null`. */
  buildIssue?: string | null;
}

interface IBench {
  supervisor: ChildProcess;
  /** Le projet jetable, répertoire du superviseur. */
  cwd: string;
  /** Le port qu'écoute le faux serveur en mode `lossWitness`. */
  port: number;
  /** Le témoin écrit par le faux serveur au bout de son arrêt (#908). */
  lossWitness: string;
  events: IBenchEvent[];
  output: () => string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  waitFor: (
    predicate: (e: IBenchEvent) => boolean,
    timeoutMs?: number,
  ) => Promise<IBenchEvent>;
}

async function launch(
  stopGraceMs: number,
  crashOnce = false,
  mode?: string,
  extra: { script?: string; lossWitness?: boolean; build?: FakeBuildMode } = {},
): Promise<IBench> {
  const cwd = makeProject(extra.build);
  const ports = await freePorts();
  const lossWitness = path.join(cwd, "loss-witness");
  const config = {
    cwd,
    ports,
    plan: plan(stopGraceMs, path.join(cwd, "host.pid"), mode),
    ...(crashOnce ? { crashOnce: path.join(cwd, "crashed") } : {}),
    ...(extra.lossWitness ? { lossWitness } : {}),
  };
  const env: NodeJS.ProcessEnv = { ...process.env, NF_NO_TTY: "1" };
  delete env.NF_DEV_CHILD;
  const supervisor = spawn(
    process.execPath,
    ["--import", TSX, extra.script ?? BENCH, JSON.stringify(config)],
    { cwd, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  supervisors.push(supervisor);
  if (supervisor.pid !== undefined) pids.add(supervisor.pid);
  const events: IBenchEvent[] = [];
  const waiters = new Set<() => void>();
  let all = "";
  let pending = "";
  supervisor.stdout?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    all += text;
    pending += text;
    let nl = pending.indexOf("\n");
    while (nl >= 0) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      const at = line.indexOf("@@");
      if (at >= 0) {
        const event = JSON.parse(line.slice(at + 2)) as IBenchEvent;
        events.push(event);
        const pid = event.type === "server" ? event.pid : event.status?.pid;
        if (typeof pid === "number") pids.add(pid);
        for (const w of waiters) w();
      }
      nl = pending.indexOf("\n");
    }
  });
  supervisor.stderr?.on("data", (chunk: Buffer) => {
    all += chunk.toString("utf8");
  });
  const exited = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) =>
    supervisor.once("exit", (code, signal) => resolve({ code, signal })),
  );
  const waitFor = (
    predicate: (e: IBenchEvent) => boolean,
    timeoutMs = 20_000,
  ): Promise<IBenchEvent> =>
    new Promise((resolve, reject) => {
      const check = (): boolean => {
        const hit = events.find(predicate);
        if (hit === undefined) return false;
        cleanup();
        resolve(hit);
        return true;
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `évènement jamais reçu en ${timeoutMs} ms — sortie du banc :\n${all}`,
          ),
        );
      }, timeoutMs);
      const listener = (): void => void check();
      const cleanup = (): void => {
        clearTimeout(timer);
        waiters.delete(listener);
      };
      waiters.add(listener);
      check();
    });
  return {
    supervisor,
    cwd,
    port: ports[0] as number,
    lossWitness,
    events,
    output: () => all,
    exited,
    waitFor,
  };
}

/** Attend la mort effective de `pid`, bornée : un témoin figé ne meurt jamais seul. */
async function deadWithin(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isPidAlive(pid);
}

const readyHost = (e: IBenchEvent): boolean =>
  e.type === "held-state" &&
  e.status?.state === "ready" &&
  typeof e.status.pid === "number";

// Les 3 plateformes : c'est le seul arrêt que Windows connaisse pour un arbre
// (aucun arrêt gracieux, axiome 6) — `kill` y vaut TerminateProcess, comme une
// console fermée. L'hôte n'a que la perte de son canal pour savoir qu'il est
// seul. Hôte qui coopère (`ok`) : un hôte GELÉ (`ignore-stop`) dont le teneur
// meurt net ne peut sortir de lui-même — sa boucle ne tourne plus — et seul
// celui qui a tué le teneur peut encore abattre l'arbre.
describe("superviseur réel tué net — linux · macOS · Windows", () => {
  it("superviseur tué net : l'hôte porté perd son canal et sort de lui-même, aucun orphelin", async () => {
    const bench = await launch(300, false, "ok");
    const ready = await bench.waitFor(readyHost);
    const hostPid = ready.status?.pid as number;
    expect(isPidAlive(hostPid)).to.equal(true);
    bench.supervisor.kill("SIGKILL");
    await bench.exited;
    expect(await deadWithin(hostPid, 3_000), "hôte porté orphelin").to.equal(
      true,
    );
  }, 40_000);
});

/** Le port se lie-t-il encore ? Constaté par une écoute éphémère. */
function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/**
 * Attend que le port soit rendu, borné. Sous Windows, le système ferme les
 * descripteurs d'un process tué APRÈS l'avoir déclaré mort : sondé dans la
 * même milliseconde, le port est encore lié (vu sur la forge). On attend le
 * fait, on ne suppose pas l'instant.
 */
async function portFreeWithin(
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portFree(port)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return portFree(port);
}

// #908 — le SERVEUR de dev, pas seulement ses hôtes : à la mort brutale du
// superviseur, il s'arrête de lui-même et rend ses ports. Deux plomberies de
// sortie : héritée (rendu `plain`, le vrai `DevSupervisor`) et en tubes (rendu
// terminal, `pipe-parent.mjs`), où la première écriture après la mort du
// lecteur lève `EPIPE`. Le témoin prouve que l'arrêt est allé AU BOUT — un
// serveur emporté par `EPIPE` meurt aussi, mais sans fermer ses serveurs.
//
// Sous Windows, le témoin n'est PAS exigé, et c'est un verdict, pas une
// tolérance (axiome 6) : le serveur n'y naît pas détaché (`spawnsAsGroupLeader`),
// et libuv range tout enfant non détaché dans un job object tué avec son
// parent. Le système emporte donc le serveur avec le superviseur, avant que la
// perte du canal ne lui parvienne : aucun orphelin, port rendu — ce qui reste
// prouvé —, mais aucun arrêt propre. Vu rouge sur la forge Windows.
describe("serveur de dev à la mort du superviseur (#908) — linux · macOS · Windows", () => {
  // Le troisième champ : le parent est-il le VRAI superviseur, qui demande
  // `livez` au serveur dès qu'il le voit écouter ? On le tue alors APRÈS cette
  // requête, jamais avant (#1164) : une connexion restée ouverte, ses octets
  // jamais lus, retenait le serveur après son arrêt — rouge intermittent sur
  // macOS, selon que le SIGKILL partait avant ou après la sonde.
  const plumbings = [
    ["sortie héritée (rendu plain, vrai superviseur)", BENCH, true],
    ["sortie en tubes (rendu terminal)", PIPE_PARENT, false],
  ] as const;
  for (const [label, script, probedByParent] of plumbings) {
    it(`superviseur tué net, ${label} : le serveur s'arrête de lui-même et rend son port`, async () => {
      const bench = await launch(300, false, "ok", {
        script,
        lossWitness: true,
      });
      const server = await bench.waitFor((e) => e.type === "server");
      const serverPid = server.pid as number;
      if (probedByParent) await bench.waitFor((e) => e.type === "request");
      expect(isPidAlive(serverPid)).to.equal(true);
      expect(await portFree(bench.port), "port jamais occupé").to.equal(false);
      bench.supervisor.kill("SIGKILL");
      await bench.exited;
      // Comment le serveur est mort (fixture `supervisor.mjs`) : sans lui, un
      // rouge de la forge ne disait que « pas de témoin ».
      const diagnosis = (): string => {
        const file = `${bench.lossWitness}.trace`;
        const trace = existsSync(file)
          ? readFileSync(file, "utf8").trim()
          : "(aucune trace)";
        return `journal du serveur :\n${trace}\n— sortie du banc :\n${bench.output()}`;
      };
      expect(
        await deadWithin(serverPid, 5_000),
        `serveur orphelin — ${diagnosis()}`,
      ).to.equal(true);
      if (spawnsAsGroupLeader()) {
        expect(
          existsSync(bench.lossWitness),
          `arrêt propre jamais allé au bout — ${diagnosis()}`,
        ).to.equal(true);
        expect(readFileSync(bench.lossWitness, "utf8")).to.equal("0");
      }
      expect(await portFreeWithin(bench.port, 5_000), "port gardé").to.equal(
        true,
      );
    }, 40_000);
  }
});

describe.skipIf(process.platform === "win32")(
  "superviseur réel — services portés de bout en bout",
  () => {
    it("le plan du serveur est acquitté et l'état de l'hôte revient au serveur COURANT", async () => {
      const bench = await launch(300);
      const ack = await bench.waitFor((e) => e.type === "held-plan-ack");
      expect(ack.accepted).to.equal(true);
      const ready = await bench.waitFor(readyHost);
      expect(ready.status?.key).to.equal("vite:bench");
      expect(isPidAlive(ready.status?.pid as number)).to.equal(true);
      bench.supervisor.kill("SIGTERM");
      await bench.exited;
    }, 40_000);

    it("serveur tombé puis relancé : l'hôte porté SURVIT, et son état va au NOUVEAU serveur", async () => {
      const bench = await launch(300, true);
      const first = await bench.waitFor((e) => e.type === "server");
      const second = await bench.waitFor(
        (e) => e.type === "server" && e.pid !== first.pid,
      );
      const ready = await bench.waitFor(
        (e) => readyHost(e) && e.from === second.pid,
      );
      // Un seul hôte de bout en bout : le plan identique du successeur l'a
      // GARDÉ (ADR-0030 §D3), il n'a été ni tué ni relancé.
      const hostPids = new Set(
        bench.events
          .map((e) => e.status?.pid)
          .filter((pid): pid is number => typeof pid === "number"),
      );
      expect([...hostPids]).to.deep.equal([ready.status?.pid]);
      expect(isPidAlive(ready.status?.pid as number)).to.equal(true);
      expect(isPidAlive(first.pid as number)).to.equal(false);
      bench.supervisor.kill("SIGTERM");
      await bench.exited;
    }, 40_000);

    it("arrêt propre (un signal) : le superviseur ne sort qu'après la mort de l'hôte porté", async () => {
      const bench = await launch(300);
      const ready = await bench.waitFor(readyHost);
      const hostPid = ready.status?.pid as number;
      const server = await bench.waitFor((e) => e.type === "server");
      bench.supervisor.kill("SIGTERM");
      const { code } = await bench.exited;
      expect(code, bench.output()).to.equal(0);
      expect(await deadWithin(hostPid, 2_000), "hôte porté survivant").to.equal(
        true,
      );
      expect(await deadWithin(server.pid as number, 2_000)).to.equal(true);
    }, 40_000);

    it("arrêt forcé (signal insistant) : l'hôte figé est abattu, sortie 130", async () => {
      // Délai de grâce démesuré (le plafond du protocole) : l'arrêt propre
      // reste bloqué sur l'hôte figé, seul l'arrêt forcé peut en venir à bout.
      const bench = await launch(60_000);
      const ready = await bench.waitFor(readyHost);
      const hostPid = ready.status?.pid as number;
      bench.supervisor.kill("SIGTERM");
      // Un doublon dans la fenêtre est absorbé (`installShutdownSignals`) :
      // l'insistance se mesure APRÈS elle.
      await new Promise((r) => setTimeout(r, DUPLICATE_SIGNAL_WINDOW_MS + 300));
      expect(isPidAlive(hostPid), "l'arrêt propre aurait dû bloquer").to.equal(
        true,
      );
      bench.supervisor.kill("SIGTERM");
      const { code } = await bench.exited;
      expect(code, bench.output()).to.equal(130);
      expect(await deadWithin(hostPid, 2_000), "hôte porté survivant").to.equal(
        true,
      );
    }, 40_000);
  },
);

/** Attend qu'un pid valide soit écrit dans le projet du banc, borné. */
async function waitPid(
  bench: IBench,
  name: string,
  timeoutMs = 20_000,
): Promise<number> {
  const file = path.join(bench.cwd, name);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pid = readPid(file);
    if (pid !== null) return pid;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(
    `aucun pid dans ${name} en ${timeoutMs} ms — sortie du banc :\n${bench.output()}`,
  );
}

// #971 — le verdict d'un build de démarrage en échec part avec le serveur
// (`DEV_BUILD_ISSUE_ENV`), qui en fait un point de son bilan. Le build réussi
// est le témoin : sans lui, un verdict posé en dur passerait.
describe("superviseur réel — le verdict du build de démarrage (#971) — linux · macOS · Windows", () => {
  it("build de démarrage en échec : le serveur lancé reçoit son verdict", async () => {
    const bench = await launch(300, false, "ok", { build: "fail" });
    const server = await bench.waitFor((e) => e.type === "server");
    expect(server.buildIssue, bench.output()).to.be.a("string");
    expect(server.buildIssue).to.contain("build en ÉCHEC");
    bench.supervisor.kill("SIGKILL");
    await bench.exited;
  }, 40_000);

  it("build de démarrage réussi : le serveur lancé ne reçoit aucun verdict", async () => {
    const bench = await launch(300, false, "ok", { build: "ok" });
    const server = await bench.waitFor((e) => e.type === "server");
    expect(server.buildIssue, bench.output()).to.equal(null);
    // Le build a bien tourné : sans lui, ce témoin ne dirait rien.
    expect(readFileSync(path.join(bench.cwd, "calls"), "utf8")).to.contain(
      "rolldown.config.ts",
    );
    bench.supervisor.kill("SIGKILL");
    await bench.exited;
  }, 40_000);
});

// #971 — un build lancé par le superviseur meurt avec lui : laissé vivant, il
// écrirait `dist/` pendant que le développeur relance. Il n'est atteint que
// parce que le superviseur le rend chef de son groupe et le retient
// (`DevBuilder.supervise`), puis l'abat à l'arrêt (`DevBuilder.killBuild`).
//
// L'arrêt FORCÉ (`DevBuilder.forceKill`) n'a pas de cas ici, et c'est un
// constat : l'arrêt propre abat le build en ~2 s (SIGTERM, puis SIGKILL), et
// un second signal n'est recevable qu'après `DUPLICATE_SIGNAL_WINDOW_MS` (3 s).
// `forceKill` est donc redondant en pratique : il ne servirait que si le
// SIGKILL de `killBuild` ne venait pas à bout du groupe dans sa seconde.
// Sous Windows, aucun arrêt gracieux d'un arbre (axiome 6) : un signal y tue
// le superviseur net, sans arrêt propre à éprouver.
describe.skipIf(process.platform === "win32")(
  "superviseur réel — l'arrêt pendant un build (#971)",
  () => {
    it("arrêt propre pendant le build de démarrage : l'ARBRE du build meurt avec le superviseur, aucun serveur lancé", async () => {
      const bench = await launch(300, false, "ok", { build: "hang" });
      const build = await waitPid(bench, "buildpid");
      const grandchild = await waitPid(bench, "grandchild");
      bench.supervisor.kill("SIGTERM");
      const { code } = await bench.exited;
      expect(code, bench.output()).to.equal(0);
      expect(
        await deadWithin(grandchild, 1_000),
        "petit-enfant du build survivant",
      ).to.equal(true);
      expect(await deadWithin(build, 1_000), "build survivant").to.equal(true);
      // Un serveur lancé puis abattu aussitôt meurt avant d'avoir parlé :
      // c'est la sortie du superviseur, sur la même horloge, qui le dit.
      expect(
        bench.events.some((e) => e.type === "server"),
        "serveur lancé malgré l'arrêt",
      ).to.equal(false);
      expect(bench.output(), "serveur lancé malgré l'arrêt").not.to.contain(
        "superviseur actif",
      );
      // Un build tué exprès n'est pas un échec : rien à annoncer.
      expect(bench.output(), "échec annoncé pour un build tué").not.to.contain(
        "build en ÉCHEC",
      );
    }, 40_000);

    it("build sourd à SIGTERM : l'arrêt propre l'abat quand même, par SIGKILL", async () => {
      const bench = await launch(300, false, "ok", { build: "deaf" });
      const build = await waitPid(bench, "buildpid");
      const grandchild = await waitPid(bench, "grandchild");
      const t0 = performance.now();
      bench.supervisor.kill("SIGTERM");
      const { code } = await bench.exited;
      const elapsed = performance.now() - t0;
      expect(code, bench.output()).to.equal(0);
      // Le témoin : un build qui serait mort au SIGTERM n'éprouverait rien.
      expect(elapsed, "le build n'a pas résisté au SIGTERM").to.be.at.least(
        1_500,
      );
      expect(await deadWithin(build, 1_000), "build survivant").to.equal(true);
      expect(
        await deadWithin(grandchild, 1_000),
        "petit-enfant du build survivant",
      ).to.equal(true);
    }, 40_000);
  },
);
