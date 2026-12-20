/**
 * Le verdict d'une sortie NON SOLLICITÉE du serveur, dans le superviseur RÉEL :
 * un vrai `DevSupervisor`, lancé dans un dossier jetable sur des ports libres,
 * relance le banc en faux serveur (`fixtures/devSupervisorCrash.fixture.mjs`),
 * qui sort comme le cas le demande. Le test lit les lignes `[dev]` du
 * superviseur — message ET couleur — et compte les serveurs lancés.
 *
 * C'est le CÂBLAGE qui est éprouvé ici : code et signal de sortie, durée de
 * vie, compteur de reprises, relance. La table complète des verdicts est celle
 * de la fonction pure (`crashVerdict.test.ts`).
 *
 * Ce que ce banc ne voit PAS, et pourquoi. (1) Qu'un verdict sans reprise ne
 * relance rien : une absence ne se constaterait qu'en attendant. (2) La remise
 * à zéro du compteur après un tel verdict : le superviseur ne relance alors
 * que par son cycle de rechargement, qui remet lui-même le compteur à zéro.
 *
 * Sans danger pour un `nodefony development` en cours : le balayage du
 * superviseur ne touche que les process de SON dossier, et un process dont le
 * dossier est inconnu est classé étranger (`splitByProject`).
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
import { afterEach, describe, expect, it, vi } from "vitest";
import { SysExit } from "../cli/sysexits";
import { ANSI } from "../service/dev/ansi";
import { waitAllDead } from "../service/dev/devProcess";

const BENCH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "devSupervisorCrash.fixture.mjs",
);
const TSX = pathToFileURL(
  createRequire(import.meta.url).resolve("tsx/esm"),
).href;

/** Comment finit un faux serveur (cf la fixture). */
interface IServerExit {
  code?: number;
  /** Durée de vie avant la sortie ; absente : sortie immédiate. */
  afterMs?: number;
  /** Le signal par lequel le faux serveur se tue lui-même. */
  signal?: NodeJS.Signals;
  /** Le signal que le faux serveur CAPTE et annonce, avant de sortir en 0. */
  caught?: NodeJS.Signals;
  /** Le faux serveur DEMANDE sa relance (`SupervisorLink.requestRestart`), puis reste en vie. */
  restart?: true;
}

interface IBench {
  dir: string;
  supervisor: ChildProcess;
  /** Résolue à la mort du superviseur. */
  exited: Promise<void>;
  /** Les verdicts écrits par le superviseur, dès qu'il y en a `count`. */
  verdicts: (count: number, timeoutMs?: number) => Promise<string[]>;
  /** Combien de serveurs le superviseur a lancés jusqu'ici. */
  launches: () => number;
  /** La sortie standard du superviseur, reçue jusqu'ici. */
  output: () => string;
}

const benches: IBench[] = [];

/** Les serveurs nés dans le projet jetable : une ligne, un PID, par lancement. */
function launchedPids(dir: string): number[] {
  const file = path.join(dir, "launches");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trimEnd().split("\n").map(Number);
}

afterEach(async () => {
  for (const bench of benches.splice(0)) {
    // Par sa poignée, jamais par un PID relu : les faux serveurs sont déjà
    // sortis, et un PID libéré peut appartenir à un autre process.
    bench.supervisor.kill("SIGKILL");
    // Attendre la mort EFFECTIVE avant de supprimer (axiome 7) — celle du
    // superviseur, puis celle d'un faux serveur encore en vie, qui sort à la
    // perte de son superviseur : un dossier qui reste le répertoire courant
    // d'un process refuse la suppression sous Windows.
    await bench.exited;
    const alive = await waitAllDead(launchedPids(bench.dir), 5_000);
    rmSync(bench.dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    // Un faux serveur qui survit à son superviseur serait un orphelin : le DIRE.
    expect(alive, "faux serveur resté en vie").to.deep.equal([]);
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

/** Un projet autonome déjà construit : le superviseur ne lance aucun build. */
function makeProject(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nf-crash-sup-"));
  mkdirSync(path.join(dir, "dist"));
  writeFileSync(path.join(dir, "dist", "index.js"), "export {};\n");
  writeFileSync(path.join(dir, "dist", "index.js.map"), "{}\n");
  return dir;
}

const HEAD = `${ANSI.dim}[dev]${ANSI.reset} `;
const VERDICT_COLORS: readonly ("red" | "yellow")[] = ["red", "yellow"];
const VERDICT =
  /^(?:le serveur ne démarre pas|serveur tué|serveur arrêté|crash rapide)/u;

/**
 * Les verdicts de crash écrits par le superviseur, dans l'ordre, sous la forme
 * `couleur: message`. La durée de vie mesurée d'un crash rapide est
 * neutralisée (`Nms`) : elle varie d'une machine à l'autre.
 */
function verdictLines(out: string): string[] {
  const lines: string[] = [];
  for (const raw of out.split("\n")) {
    const at = raw.indexOf(HEAD);
    if (at < 0 || !raw.endsWith(ANSI.reset)) continue;
    const body = raw.slice(at + HEAD.length, -ANSI.reset.length);
    for (const color of VERDICT_COLORS) {
      if (!body.startsWith(ANSI[color])) continue;
      const message = body.slice(ANSI[color].length);
      if (VERDICT.test(message)) {
        lines.push(`${color}: ${message.replace(/\(\d+ms\)/u, "(Nms)")}`);
      }
    }
  }
  return lines;
}

async function launch(exits: readonly IServerExit[]): Promise<IBench> {
  const dir = makeProject();
  const ports = await freePorts();
  const env: NodeJS.ProcessEnv = { ...process.env, NF_NO_TTY: "1" };
  delete env.NF_DEV_CHILD;
  const supervisor = spawn(
    process.execPath,
    ["--import", TSX, BENCH, JSON.stringify({ cwd: dir, ports, exits })],
    { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  // Les lignes `[dev]` sortent sur la sortie standard ; l'erreur ne sert qu'au
  // diagnostic. Deux tampons : mêlés, un fragment de l'une couperait l'autre.
  let out = "";
  let err = "";
  let ended = false;
  const waiters = new Set<() => void>();
  const wake = (): void => {
    for (const w of waiters) w();
  };
  supervisor.stdout?.setEncoding("utf8").on("data", (text: string) => {
    out += text;
    wake();
  });
  supervisor.stderr?.setEncoding("utf8").on("data", (text: string) => {
    err += text;
  });
  const exited = new Promise<void>((resolve) =>
    supervisor.once("exit", () => resolve()),
  );
  // `close` et non `exit` : toute la sortie du superviseur est alors reçue.
  supervisor.once("close", () => {
    ended = true;
    wake();
  });
  const verdicts = (count: number, timeoutMs = 20_000): Promise<string[]> =>
    new Promise((resolve, reject) => {
      const fail = (why: string): void => {
        cleanup();
        reject(
          new Error(
            `${why} — ${count} verdict(s) attendu(s), sortie du banc :\n${out}\n${err}`,
          ),
        );
      };
      const check = (): void => {
        const lines = verdictLines(out);
        if (lines.length >= count) {
          cleanup();
          resolve(lines);
        } else if (ended) {
          fail("superviseur fini avant ses verdicts");
        }
      };
      const timer = setTimeout(
        () => fail(`verdict jamais écrit en ${timeoutMs} ms`),
        timeoutMs,
      );
      const cleanup = (): void => {
        clearTimeout(timer);
        waiters.delete(check);
      };
      waiters.add(check);
      check();
    });
  const bench: IBench = {
    dir,
    supervisor,
    exited,
    verdicts,
    launches: () => launchedPids(dir).length,
    output: () => out,
  };
  benches.push(bench);
  return bench;
}

const WAIT_FOR_CHANGE = "en attente d'un changement";
const NO_BOOT_ADVICE = "corrige puis sauvegarde (voir le diagnostic ci-dessus)";

describe("superviseur réel — verdict d'une sortie non sollicitée du serveur — linux · macOS · Windows", () => {
  const immediate: readonly (readonly [string, number, string])[] = [
    [
      "sortie 78 (EX_CONFIG) : « configuration invalide », en rouge",
      SysExit.CONFIG,
      `red: le serveur ne démarre pas (configuration invalide, code 78) — ${NO_BOOT_ADVICE}`,
    ],
    [
      "sortie 69 (EX_UNAVAILABLE) : « aucun serveur démarré », en rouge",
      SysExit.UNAVAILABLE,
      `red: le serveur ne démarre pas (aucun serveur démarré, code 69) — ${NO_BOOT_ADVICE}`,
    ],
    [
      "sortie propre (code 0) : « serveur arrêté », en jaune",
      0,
      `yellow: serveur arrêté (code 0) — ${WAIT_FOR_CHANGE}`,
    ],
  ];
  for (const [title, code, verdict] of immediate) {
    it(
      title,
      async () => {
        const bench = await launch([{ code }]);
        expect(await bench.verdicts(1)).to.deep.equal([verdict]);
        expect(bench.launches()).to.equal(1);
      },
      40_000,
    );
  }

  it("crash tardif (code 1 passé le seuil de crash rapide) : « serveur arrêté », en rouge", async () => {
    // 3,3 s : au-delà du seuil (`crashVerdict.ts#FAST_CRASH_MS`, 3 s). La durée
    // de vie est celle que le superviseur mesure, du lancement à la fin du
    // process : jamais plus courte que la minuterie du faux serveur.
    const bench = await launch([{ code: 1, afterMs: 3_300 }]);
    expect(await bench.verdicts(1, 30_000)).to.deep.equal([
      `red: serveur arrêté (code 1) — ${WAIT_FOR_CHANGE}`,
    ]);
    expect(bench.launches()).to.equal(1);
  }, 40_000);

  it("crash rapide en série : reprises 1/3, 2/3, 3/3, puis abandon au plafond — quatre serveurs lancés", async () => {
    // Chaque faux serveur doit vivre moins de 3 s, démarrage sous `tsx` compris
    // (le superviseur lui transmet ses drapeaux node) : ~0,2 s mesuré, marge ×15.
    const bench = await launch([
      { code: 1 },
      { code: 1 },
      { code: 1 },
      { code: 1 },
    ]);
    expect(await bench.verdicts(4, 30_000)).to.deep.equal([
      "yellow: crash rapide (Nms) — retry 1/3",
      "yellow: crash rapide (Nms) — retry 2/3",
      "yellow: crash rapide (Nms) — retry 3/3",
      "red: crash rapide ×3 — abandon ; corrige puis sauvegarde",
    ]);
    expect(bench.launches()).to.equal(4);
  }, 40_000);
});

// Sous Windows, un process ne meurt pas d'un signal : `process.kill` y vaut
// TerminateProcess, et le parent lit un code de sortie, jamais un signal — le
// faux serveur ne peut pas y jouer ce cas. La table de la fonction pure le
// couvre sur les trois systèmes.
describe.skipIf(process.platform === "win32")(
  "superviseur réel — serveur tué par un signal externe",
  () => {
    const signals: readonly NodeJS.Signals[] = ["SIGTERM", "SIGKILL"];
    for (const signal of signals) {
      it(`serveur tué par ${signal} : « signal EXTERNE », en jaune`, async () => {
        const bench = await launch([{ signal }]);
        expect(await bench.verdicts(1)).to.deep.equal([
          `yellow: serveur tué par un signal EXTERNE (${signal}) — un autre process a ` +
            "pris les ports (autre lancement dev, kill de port ?). Sauvegarde un " +
            "fichier pour relancer ICI, ou arrête ce superviseur (Ctrl+C) si " +
            "l'autre runtime est légitime",
        ]);
        expect(bench.launches()).to.equal(1);
      }, 40_000);
    }
  },
);

// #1273 — le serveur CAPTE le signal, l'annonce sur le canal et sort en 0 :
// le superviseur doit nommer le signal, pas « code 0 ». Même réserve Windows
// qu'au-dessus : `process.kill` y termine le process sans le laisser capter.
describe.skipIf(process.platform === "win32")(
  "superviseur réel — serveur arrêté proprement sur un signal capté et annoncé",
  () => {
    it("SIGTERM capté : le signal est nommé, en jaune, sans relance", async () => {
      const bench = await launch([{ caught: "SIGTERM" }]);
      expect(await bench.verdicts(1)).to.deep.equal([
        "yellow: serveur arrêté par un SIGTERM venu d'un autre process — " +
          "sauvegarde un fichier ou /restart pour le relancer, Ctrl+C pour quitter",
      ]);
      expect(bench.launches()).to.equal(1);
    }, 40_000);
  },
);

// #1360 — le serveur DEMANDE sa relance (un bouton de l'application, derrière
// SON pare-feu) : le superviseur le remplace par le chemin de `/restart`, et le
// terminal dit d'où vient le rechargement.
describe("superviseur réel — relance demandée par le serveur — linux · macOS · Windows", () => {
  it("un NOUVEAU serveur remplace l'ancien, mort, et le terminal nomme la demande", async () => {
    const bench = await launch([{ restart: true }]);
    await vi.waitFor(
      () => {
        expect(bench.launches()).to.equal(2);
        expect(bench.output()).to.include("redémarrage demandé par le serveur");
      },
      { timeout: 20_000, interval: 50 },
    );
    const pids = launchedPids(bench.dir);
    expect(new Set(pids).size, "deux pid distincts").to.equal(2);
    expect(
      await waitAllDead(pids.slice(0, 1), 5_000),
      "l'ancien serveur",
    ).to.deep.equal([]);
    expect(bench.output()).to.not.include("non lancé");
  }, 40_000);
});
