/*
 *   Le terminal de développement, côté superviseur (#536) : un seul écrivain.
 *
 *   La sortie du serveur arrive par des tubes, celle du superviseur aussi ;
 *   `DevTerminal` l'inscrit dans l'historique ET l'affiche sur la surface
 *   `inline` (le rendu de #533), barre d'état redessinée dessous. Les flux sont
 *   factices : on lit exactement ce qui partirait au terminal.
 */

import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { DevTerminal } from "../service/dev/DevTerminal";
import { onProcessEnded } from "../service/dev/devProcess";
import { CLEAR_SCREEN } from "../service/dev/outputMode";
import { eraseBlock, ERASE_LINE } from "../service/dev/statusLine";
import {
  buildStartupView,
  renderStatusBar,
  type IStartupView,
} from "../service/dev/startupScreen";
import { brandMark } from "../cli/brand";
import { resolveBootLinks, type IBootReport } from "../kernel/bootReport";
import {
  relayServerOutput,
  relayedTerminalEnv,
} from "../service/dev/DevSupervisor";
import { DEV_TERMINAL_ENV, parseTerminalVerdict } from "../runtime/isTerminal";

/** Un flux de terminal factice qui enregistre tout ce qui s'y écrit. */
const stream = (columns = 100, rows = 40) => {
  const written: string[] = [];
  return {
    columns,
    rows,
    written,
    write: (chunk: string | Uint8Array): boolean => {
      written.push(String(chunk));
      return true;
    },
  };
};

const servers = [
  {
    type: "http",
    scheme: "http",
    port: 5151,
    address: "127.0.0.1",
    url: "http://127.0.0.1:5151",
  },
];

/** Un bilan minimal de serveur prêt. */
const view = (): IStartupView =>
  buildStartupView(
    {
      durationMs: 1200,
      modulesLoaded: ["a"],
      manifestEntries: 1,
      modulesSkipped: [],
      modulesGated: [],
      warnings: 0,
      errors: 0,
      criticals: null,
      serversExpected: true,
      serversListening: servers,
      healthy: true,
      open: resolveBootLinks(servers, []),
      notices: [],
    } as IBootReport,
    {
      version: "10.0.0",
      environment: "development",
      root: "/app",
      frontend: null,
      data: [],
      processes: null,
      firewall: null,
      supervised: true,
      inspector: null,
    },
  );

const ctx = { project: "mon-app", readyAt: "16:48", reloads: 0 };
const mark = brandMark("unicode", false);

const make = () => {
  const out = stream();
  const err = stream();
  const terminal = new DevTerminal({
    stdout: out,
    stderr: err,
    color: false,
    charset: "unicode",
    mark,
  });
  const bar = renderStatusBar(
    view(),
    ctx,
    { color: false, columns: 100, rows: 40, charset: "unicode" },
    mark,
  ).join("\n");
  return { out, err, terminal, bar };
};

describe("DevTerminal — un seul écrivain (#536)", () => {
  it("la barre en ligne assainit le nom du projet (presse-papiers, titre, effacement)", () => {
    const { out, terminal } = make();
    terminal.setStatus(
      view(),
      { ...ctx, project: "app\x1b]52;c;aGk=\x07\x1b]0;titre\x07\x1b[2Jx" },
      "ready",
    );
    const all = out.written.join("");
    expect(all).to.include("app");
    expect(all).to.not.include("\x1b]52");
    expect(all).to.not.include("\x1b]0;");
    expect(all).to.not.include("\x1b[2J");
    terminal.close();
  });

  it("inscrit ET affiche la sortie du serveur, couleurs gardées", () => {
    const { out, terminal } = make();
    terminal.ingest("server", "out", Buffer.from("\x1b[32mprêt\x1b[0m\n"));
    expect(out.written).to.deep.equal(["\x1b[32mprêt\x1b[0m\n"]);
    expect(terminal.since(0).map((e) => [e.channel, e.text])).to.deep.equal([
      ["server", "\x1b[32mprêt\x1b[0m"],
    ]);
  });

  it("la barre suit le bilan : effacée avant chaque ligne, redessinée dessous", () => {
    const { out, terminal, bar } = make();
    terminal.setStatus(view(), ctx, "ready");
    terminal.ingest("server", "out", "GET / 200\n");
    terminal.ingest("supervisor", "out", "[dev] ↻ changement\n");
    const height = bar.split("\n").length;
    expect(out.written).to.deep.equal([
      bar,
      eraseBlock(height),
      "GET / 200\n",
      bar,
      eraseBlock(height),
      "[dev] ↻ changement\n",
      bar,
    ]);
  });

  it("serveur qui redémarre : la barre disparaît, revient avec le bilan suivant", () => {
    const { out, terminal, bar } = make();
    terminal.setStatus(view(), ctx, "ready");
    terminal.setPhase("restarting");
    terminal.ingest("server", "out", "boot\n");
    expect(out.written.slice(1)).to.deep.equal([
      eraseBlock(bar.split("\n").length),
      "boot\n",
    ]);
    terminal.setStatus(view(), ctx, "ready");
    expect(out.written.at(-1)).to.equal(bar);
  });

  it("la sortie d'erreur efface aussi la barre (sur la sortie standard) avant d'écrire", () => {
    const { out, err, terminal, bar } = make();
    terminal.setStatus(view(), ctx, "ready");
    terminal.ingest("server", "err", "Error: boom\n");
    expect(out.written).to.deep.equal([
      bar,
      eraseBlock(bar.split("\n").length),
      bar,
    ]);
    expect(err.written).to.deep.equal(["Error: boom\n"]);
  });

  it.each(["vite:default", "run:1"])(
    "ESC[2J venu du canal %s n'efface RIEN : la séquence est retirée (ADR-0030 §D6)",
    (channel) => {
      const { out, terminal } = make();
      terminal.ingest("server", "out", "lu par le développeur\n");
      terminal.ingest(channel, "out", `${CLEAR_SCREEN}[vite:default] prêt\n`);
      expect(out.written.join("")).to.not.include(CLEAR_SCREEN);
      expect(terminal.since(0).map((e) => e.text)).to.deep.equal([
        "lu par le développeur",
        "[vite:default] prêt",
      ]);
    },
  );

  it("ESC[2J garde son sens (page propre) ; un déplacement de curseur est retiré", () => {
    const { out, terminal } = make();
    terminal.ingest("server", "out", `${CLEAR_SCREEN}en-tête\n\x1b[5Agarde\n`);
    expect(out.written).to.deep.equal([CLEAR_SCREEN, "en-tête\ngarde\n"]);
    expect(terminal.since(0).map((e) => e.text)).to.deep.equal([
      "en-tête",
      "garde",
    ]);
  });

  it("le retour en colonne 1 de readline (ESC[1G) devient \\r : le spinner réécrit sa ligne", () => {
    const { out, terminal } = make();
    terminal.ingest("server", "out", "\x1b[2K\x1b[1G⠋ boot…");
    terminal.ingest("server", "out", "\x1b[2K\x1b[1G⠙ boot…");
    terminal.ingest("server", "out", "\x1b[2K\x1b[1G✓ boot\n");
    expect(out.written.join("")).to.equal(
      "\x1b[2K\r⠋ boot…\x1b[2K\r⠙ boot…\x1b[2K\r✓ boot\n",
    );
    // L'historique ne garde que la dernière image de la ligne.
    expect(terminal.since(0).map((e) => e.text)).to.deep.equal(["✓ boot"]);
  });

  it("une séquence ou un caractère coupés entre deux paquets attendent la suite", () => {
    const { out, terminal } = make();
    const e = Buffer.from("é");
    terminal.ingest("server", "out", Buffer.from("\x1b[3"));
    terminal.ingest(
      "server",
      "out",
      Buffer.concat([Buffer.from("1mr"), e.subarray(0, 1)]),
    );
    terminal.ingest(
      "server",
      "out",
      Buffer.concat([e.subarray(1), Buffer.from("\n")]),
    );
    expect(out.written.join("")).to.equal("\x1b[31mré\n");
    expect(terminal.since(0).map((x) => x.text)).to.deep.equal(["\x1b[31mré"]);
  });

  it("deux services portés : la fin coupée de l'un ne se colle jamais à la ligne de l'autre", () => {
    const { out, terminal } = make();
    const e = Buffer.from("é");
    terminal.ingest("vite:a", "out", Buffer.from("\x1b[3"));
    terminal.ingest("vite:b", "out", Buffer.from("ligne-b\n"));
    terminal.ingest(
      "vite:a",
      "out",
      Buffer.concat([Buffer.from("1mr"), e.subarray(0, 1)]),
    );
    terminal.ingest("vite:b", "out", Buffer.from("x\n"));
    terminal.ingest(
      "vite:a",
      "out",
      Buffer.concat([e.subarray(1), Buffer.from("\n")]),
    );
    // L'écran est UN terminal : la ligne en cours de A y est déjà écrite quand
    // B arrive, B la suit. Mais aucun octet n'est mangé ni mal décodé — avant
    // le couloir, le reste de séquence de A mangeait le « l » de B, et les
    // demi-caractères devenaient « � » des deux côtés.
    expect(out.written.join("")).to.equal("ligne-b\n\x1b[31mrx\né\n");
    expect(terminal.since(0).map((x) => x.text)).to.deep.equal([
      "ligne-b",
      "x",
      "\x1b[31mré",
    ]);
  });

  it("le spinner du superviseur : une seule entrée d'historique, la ligne finale", () => {
    const { terminal } = make();
    terminal.ingest("supervisor", "out", `${ERASE_LINE}[dev] ⠋ build…`);
    terminal.ingest("supervisor", "out", `${ERASE_LINE}[dev] ⠙ build…`);
    terminal.ingest("supervisor", "out", `${ERASE_LINE}[dev] ✓ build OK\n`);
    expect(terminal.since(0).map((x) => x.text)).to.deep.equal([
      "\x1b[2K[dev] ✓ build OK",
    ]);
  });

  it("flush : la dernière ligne sans fin d'un serveur arrêté entre dans l'historique", () => {
    const { terminal } = make();
    terminal.ingest("server", "err", "    at boot (index.js:1:1)");
    terminal.flush("server");
    expect(terminal.since(0).map((x) => x.text)).to.deep.equal([
      "    at boot (index.js:1:1)",
    ]);
  });

  it("close retire la barre une fois et rend les flux ; plus rien ne s'écrit ensuite", () => {
    const { out, terminal, bar } = make();
    const original = out.write;
    terminal.setStatus(view(), ctx, "ready");
    terminal.close();
    terminal.close();
    terminal.ingest("server", "out", "tard\n");
    expect(out.written).to.deep.equal([
      bar,
      eraseBlock(bar.split("\n").length),
    ]);
    expect(out.write).to.equal(original);
  });
});

describe("environnement d'un serveur relayé (#536)", () => {
  it("porte le verdict et la profondeur de couleur du terminal", () => {
    const env = relayedTerminalEnv({}, { columns: 120, rows: 30 }, 24);
    expect(parseTerminalVerdict(env[DEV_TERMINAL_ENV] ?? "")).to.deep.equal({
      input: false,
      columns: 120,
      rows: 30,
    });
    expect(env.FORCE_COLOR).to.equal("3");
  });

  it("respecte NO_COLOR et un FORCE_COLOR déjà posé", () => {
    expect(
      relayedTerminalEnv({ NO_COLOR: "1" }, { columns: 80, rows: 24 }, 24)
        .FORCE_COLOR,
    ).to.equal(undefined);
    expect(
      relayedTerminalEnv({ FORCE_COLOR: "0" }, { columns: 80, rows: 24 }, 24)
        .FORCE_COLOR,
    ).to.equal(undefined);
  });

  it("FORCE_COLOR suit la profondeur : 24 bits → 3, 8 bits → 2, 4 bits → 1, monochrome → absent", () => {
    const size = { columns: 80, rows: 24 };
    expect(relayedTerminalEnv({}, size, 24).FORCE_COLOR).to.equal("3");
    expect(relayedTerminalEnv({}, size, 8).FORCE_COLOR).to.equal("2");
    expect(relayedTerminalEnv({}, size, 4).FORCE_COLOR).to.equal("1");
    expect(relayedTerminalEnv({}, size, 1).FORCE_COLOR).to.equal(undefined);
  });

  it("des dimensions absentes ou nulles reviennent à 80×24", () => {
    for (const size of [
      { columns: undefined, rows: undefined },
      { columns: 0, rows: 0 },
    ]) {
      const env = relayedTerminalEnv({}, size, 1);
      expect(parseTerminalVerdict(env[DEV_TERMINAL_ENV] ?? "")).to.deep.equal({
        input: false,
        columns: 80,
        rows: 24,
      });
    }
  });
});

/**
 * Ce que fait le système d'un tube hérité par un PETIT-ENFANT, une fois le
 * processus du milieu sorti — CONSTATÉ, jamais déduit de la plateforme.
 *
 * - `holds` : le petit-enfant garde le tube, `close` attend ses écritures
 *   (POSIX) — le décor des deux cas ci-dessous existe ;
 * - `closed` : le tube se ferme avec le processus du milieu et ce qu'écrit le
 *   petit-enfant n'arrive JAMAIS — le décor n'existe pas ici ;
 * - `late` : `close` passe AVANT des données qui arrivent quand même — un
 *   verdict armé sur `close` les précéderait : défaut, les cas doivent rougir.
 */
async function grandchildPipe(): Promise<"holds" | "closed" | "late"> {
  const late = "setTimeout(() => process.stdout.write('late\\n'), 300);";
  const child = spawn(
    process.execPath,
    [
      "-e",
      "require('node:child_process').spawn(process.execPath, ['-e', " +
        JSON.stringify(late) +
        "], { stdio: ['ignore', 'inherit', 'inherit'] }).unref();",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  let closed = false;
  let seen: "before" | "after" | null = null;
  child.stdout.on("data", (d: Buffer) => {
    if (d.toString().includes("late")) seen ??= closed ? "after" : "before";
  });
  await new Promise((r) => child.once("close", r));
  closed = true;
  if (seen === "before") return "holds";
  await new Promise((r) => setTimeout(r, 1_500));
  return seen === "after" ? "late" : "closed";
}

const GRANDCHILD_PIPE = await grandchildPipe();

describe("serveur relayé — un vrai processus en tube (#536)", () => {
  /**
   * Un « serveur » relayé comme sous le superviseur. Sa pile est écrite par
   * un petit-enfant qui hérite du tube, APRÈS la sortie du serveur : c'est le
   * cas où `exit` précède la fin des flux — de façon déterministe.
   */
  const crash = (lines: number, lateMs: number, graceMs = 30_000) =>
    new Promise<{ order: string[]; out: string[] }>((resolve) => {
      const out = stream();
      const terminal = new DevTerminal({
        stdout: out,
        color: false,
        charset: "unicode",
        mark,
      });
      const late =
        `setTimeout(() => { const pile = Array.from({ length: ${lines} }, (_, i) => '    at frame' + i + ' (index.js:' + i + ':1)').join('\\n');` +
        "process.stderr.write('Error: boom\\n' + pile + '\\n'); }, " +
        `${lateMs});`;
      const script =
        "process.stdout.write('boot\\n');" +
        "require('node:child_process').spawn(process.execPath, ['-e', " +
        JSON.stringify(late) +
        "], { stdio: ['ignore', 'inherit', 'inherit'] }).unref();" +
        "process.exitCode = 1;";
      const child = spawn(process.execPath, ["-e", script], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      relayServerOutput(child, terminal);
      onProcessEnded(
        child,
        (code) => {
          terminal.flush("server");
          terminal.ingest(
            "supervisor",
            "out",
            `[dev] serveur arrêté (code ${code})\n`,
          );
          resolve({
            order: terminal.since(0).map((e) => e.text),
            out: out.written,
          });
        },
        graceMs,
      );
    });

  it("la sortie du serveur passe par le superviseur, et atteint l'écran", async () => {
    const { order, out } = await crash(3, 0);
    expect(out.join("")).to.contain("boot\n");
    expect(order[0]).to.equal("boot");
  }, 30_000);

  // Sans petit-enfant qui garde le tube, `exit` et la fin des flux coïncident :
  // ces deux cas n'auraient rien à prouver (le troisième passerait à vide).
  it.skipIf(GRANDCHILD_PIPE === "closed")(
    "crash au démarrage : TOUTE la pile s'affiche AVANT le verdict",
    async () => {
      expect(
        GRANDCHILD_PIPE,
        "`close` a précédé des données encore en route : le verdict passerait AVANT la pile",
      ).to.not.equal("late");
      const lines = 2000;
      const { order } = await crash(lines, 300);
      const verdict = order.findIndex((t) =>
        t.startsWith("[dev] serveur arrêté"),
      );
      expect(verdict).to.equal(order.length - 1);
      expect(order[verdict - 1]).to.equal(
        `    at frame${lines - 1} (index.js:${lines - 1}:1)`,
      );
      expect(order[verdict]).to.equal("[dev] serveur arrêté (code 1)");
    },
    30_000,
  );

  it.skipIf(GRANDCHILD_PIPE === "closed")(
    "un petit-enfant qui garde le tube ne tait pas le verdict : il part après le délai de grâce",
    async () => {
      // La pile arrive dans 5 s ; le verdict, lui, n'attend que 200 ms après `exit`.
      // Son absence prouve que le verdict n'a pas attendu le tube : un
      // chronomètre compterait aussi le démarrage de `node`, 4,5 s sous charge.
      const { order } = await crash(1, 5_000, 200);
      expect(order.at(-1)).to.equal("[dev] serveur arrêté (code 1)");
      expect(order.some((t) => t.includes("Error: boom"))).to.equal(false);
    },
    30_000,
  );
});
