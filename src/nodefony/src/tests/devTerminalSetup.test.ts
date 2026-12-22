/**
 * La négociation de la surface du superviseur (`devTerminalSetup.ts`), la
 * machine INJECTÉE : Windows, une version de Node, un clavier qui n'est pas
 * un terminal, une sonde muette ou répondue — prouvés sur n'importe quel
 * système, sans terminal réel.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  followTerminalSize,
  fullscreenOptions,
  mouseAllowed,
  negotiateFullscreen,
  processTerminalEnvironment,
  readProjectName,
  type ITerminalEnvironment,
} from "../service/dev/devTerminalSetup";

/** Un clavier factice : terminal ou non, il retient son mode brut. */
class FakeInput extends EventEmitter {
  raw = false;
  constructor(readonly isTTY: boolean) {
    super();
  }
  setRawMode(mode: boolean): this {
    this.raw = mode;
    return this;
  }
  resume(): this {
    return this;
  }
  pause(): this {
    return this;
  }
}

/** Un écran factice ; `answer` est ce que le terminal répond à la sonde. */
function screen(input: FakeInput, answer: string | null) {
  return {
    isTTY: true,
    write(chunk: string): boolean {
      if (answer !== null && chunk.includes("\x1b[")) {
        setImmediate(() => input.emit("data", answer));
      }
      return true;
    },
    getColorDepth: () => 8,
  };
}

function machine(
  over: Partial<ITerminalEnvironment> & { answer?: string | null } = {},
): ITerminalEnvironment {
  const stdin = new FakeInput(true);
  const { answer = null, ...rest } = over;
  return {
    argv: [],
    env: {},
    platform: "linux",
    nodeVersion: "26.0.0",
    stdin,
    stdout: screen(stdin, answer),
    ...rest,
  };
}

function host() {
  const lines: string[] = [];
  let quits = 0;
  return {
    lines,
    quits: () => quits,
    host: {
      write: (text: string) => void lines.push(text),
      quit: () => void (quits += 1),
      writeTerminal: () => true,
    },
  };
}

/** Position du curseur seule : le terminal répond, sans sortie synchronisée. */
const ANSWER = "\x1b[3;7R";

describe("devTerminalSetup — la machine du process réel", () => {
  it("rend argv, env, plateforme et version de Node du process", () => {
    const environment = processTerminalEnvironment();
    expect(environment.argv).to.equal(process.argv);
    expect(environment.env).to.equal(process.env);
    expect(environment.platform).to.equal(process.platform);
    expect(environment.nodeVersion).to.equal(process.versions.node);
  });

  it("clavier et écran sont lus à l'accès, jamais à la construction", () => {
    const environment = processTerminalEnvironment();
    for (const key of ["stdin", "stdout"] as const) {
      const descriptor = Object.getOwnPropertyDescriptor(environment, key);
      expect(typeof descriptor?.get).to.equal("function");
    }
    expect(environment.stdout).to.equal(process.stdout);
  });
});

describe("devTerminalSetup — le nom du projet dans la barre", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function project(manifest: string | null): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "nf-terminal-setup-"));
    dirs.push(dir);
    if (manifest !== null)
      writeFileSync(path.join(dir, "package.json"), manifest);
    return dir;
  }

  it("le nom déclaré par le package.json", () => {
    expect(readProjectName(project('{"name":"mon-app"}'))).to.equal("mon-app");
  });

  it("sans package.json, nom vide, nom qui n'est pas un texte, JSON cassé : le dossier", () => {
    for (const manifest of [null, '{"name":""}', '{"name":42}', "{", "[]"]) {
      const dir = project(manifest);
      expect(readProjectName(dir)).to.equal(path.basename(dir));
    }
  });
});

describe("devTerminalSetup — la taille du terminal (#1386)", () => {
  it("🔴 SIGWINCH redessine même quand Node n'émet pas `resize` ; seul `resize` relaie la taille", () => {
    const stdout = Object.assign(new EventEmitter(), { columns: 80, rows: 24 });
    const signals = new EventEmitter();
    const calls: string[] = [];
    followTerminalSize(
      { stdout, signals },
      {
        resize: () => calls.push("resize"),
        repaint: () => calls.push("repaint"),
      },
      (columns, rows) => calls.push(`${columns}x${rows}`),
    );
    signals.emit("SIGWINCH");
    expect(calls).to.deep.equal(["repaint"]);
    stdout.emit("resize");
    expect(calls).to.deep.equal(["repaint", "resize", "80x24"]);
    stdout.columns = 0;
    stdout.emit("resize");
    expect(calls.slice(3)).to.deep.equal(["resize"]);
  });
});

describe("devTerminalSetup — la souris", () => {
  it("hors Windows : permise, sans un mot", () => {
    const { host: h, lines } = host();
    expect(mouseAllowed(machine({ nodeVersion: "24.0.0" }), h)).to.equal(true);
    expect(lines).to.deep.equal([]);
  });

  it("Windows sous Node 24.1 : laissée au terminal, et dit", () => {
    const { host: h, lines } = host();
    expect(
      mouseAllowed(machine({ platform: "win32", nodeVersion: "24.1.0" }), h),
    ).to.equal(false);
    expect(lines).to.have.length(1);
    expect(lines[0]).to.match(
      /^\[dev\] souris laissée au terminal : .*Node 24\.1\.0.* — molette et PgUp défilent\n$/u,
    );
  });

  it("Windows sous Node 24.2 : permise", () => {
    const { host: h, lines } = host();
    expect(
      mouseAllowed(machine({ platform: "win32", nodeVersion: "24.2.0" }), h),
    ).to.equal(true);
    expect(lines).to.deep.equal([]);
  });
});

describe("devTerminalSetup — le plein écran", () => {
  it("interdit (NF_DEV_UI=0) : en ligne, sans un mot", async () => {
    const { host: h, lines } = host();
    const env = { NF_DEV_UI: "0" };
    expect(await negotiateFullscreen(machine({ env }), h)).to.equal(null);
    expect(lines).to.deep.equal([]);
  });

  it("Windows sans demande : en ligne par défaut, sans un mot", async () => {
    const { host: h, lines } = host();
    const environment = machine({ platform: "win32", answer: ANSWER });
    expect(await negotiateFullscreen(environment, h)).to.equal(null);
    expect(lines).to.deep.equal([]);
  });

  it("valeur invalide : ignorée, et dit", async () => {
    const { host: h, lines } = host();
    await negotiateFullscreen(machine({ env: { NF_DEV_UI: "oui" } }), h);
    expect(lines[0]).to.equal(
      "[dev] NF_DEV_UI=oui ignorée : 1 demande le plein écran, 0 l'interdit\n",
    );
  });

  it("demandé, clavier qui n'est pas un terminal : en ligne, et dit", async () => {
    const { host: h, lines } = host();
    const environment = machine({
      env: { NF_DEV_UI: "1" },
      stdin: new FakeInput(false),
    });
    expect(await negotiateFullscreen(environment, h)).to.equal(null);
    expect(lines).to.deep.equal([
      "[dev] plein écran demandé, mais le clavier n'est pas un terminal — affichage en ligne\n",
    ]);
  });

  it("par défaut (hors Windows), clavier qui n'est pas un terminal : en ligne, SANS un mot", async () => {
    const { host: h, lines } = host();
    const environment = machine({ stdin: new FakeInput(false) });
    expect(await negotiateFullscreen(environment, h)).to.equal(null);
    expect(lines).to.deep.equal([]);
  });

  it("demandé, sonde muette : en ligne, et dit", async () => {
    const { host: h, lines } = host();
    const environment = machine({ env: { NF_DEV_UI: "1" }, answer: null });
    expect(await negotiateFullscreen(environment, h)).to.equal(null);
    expect(lines).to.deep.equal([
      "[dev] plein écran demandé, mais le terminal n'a pas répondu à la sonde — affichage en ligne\n",
    ]);
  });

  it("sonde répondue : le plein écran, sur CE clavier, et la sortie rend la main", async () => {
    const { host: h, lines, quits } = host();
    const environment = machine({ answer: ANSWER });
    const options = await negotiateFullscreen(environment, h);
    expect(options).not.to.equal(null);
    expect(options?.input).to.equal(environment.stdin);
    expect(options?.synchronized).to.equal(false);
    options?.onQuit();
    expect(quits()).to.equal(1);
    expect(lines).to.deep.equal([]);
  });

  // #1006 — la table du clavier américain ne vaut que là où le terminal le
  // déclare : ailleurs, `ESC &` est Option+1 d'un AZERTY, pas l'onglet 7.
  it("les symboles des chiffres valent un rang SEULEMENT sous un terminal qui se déclare vscode", async () => {
    const { host: h } = host();
    const vscode = await negotiateFullscreen(
      machine({ answer: ANSWER, env: { TERM_PROGRAM: "vscode" } }),
      h,
    );
    expect(vscode?.usKeyPositions).to.equal(true);
    for (const TERM_PROGRAM of ["Apple_Terminal", "iTerm.app", undefined]) {
      const other = await negotiateFullscreen(
        machine({ answer: ANSWER, env: { TERM_PROGRAM } }),
        h,
      );
      expect(other?.usKeyPositions, String(TERM_PROGRAM)).to.equal(false);
    }
  });

  it("rendu invalide (NF_DEV_PAINT) : ignoré, et dit", async () => {
    const { host: h, lines } = host();
    const environment = machine({
      env: { NF_DEV_PAINT: "vite" },
      answer: ANSWER,
    });
    await negotiateFullscreen(environment, h);
    expect(lines[0]).to.equal(
      "[dev] NF_DEV_PAINT=vite ignorée : scroll, diff ou full\n",
    );
  });
});

describe("devTerminalSetup — plein écran et souris ensemble", () => {
  it("souris demandée sans plein écran : non captée, et dit", async () => {
    const { host: h, lines } = host();
    const env = { NF_DEV_UI: "0", NF_DEV_MOUSE: "1" };
    expect(await fullscreenOptions(machine({ env }), h)).to.equal(null);
    expect(lines).to.deep.equal([
      "[dev] souris non captée : elle ne se capte qu'en plein écran (--ui)\n",
    ]);
  });

  it("valeur de souris invalide : ignorée, et dit", async () => {
    const { host: h, lines } = host();
    const env = { NF_DEV_UI: "0", NF_DEV_MOUSE: "non" };
    await fullscreenOptions(machine({ env }), h);
    expect(lines[0]).to.equal(
      "[dev] NF_DEV_MOUSE=non ignorée : 1 demande la capture de la souris, 0 l'interdit\n",
    );
  });

  it("plein écran et souris demandée, hors Windows : captée", async () => {
    const { host: h } = host();
    const environment = machine({ env: { NF_DEV_MOUSE: "1" }, answer: ANSWER });
    expect((await fullscreenOptions(environment, h))?.mouse).to.equal(true);
  });

  it("plein écran et souris demandée, Windows sous Node 24.1 : laissée au terminal", async () => {
    const { host: h, lines } = host();
    const environment = machine({
      platform: "win32",
      nodeVersion: "24.1.0",
      env: { NF_DEV_UI: "1", NF_DEV_MOUSE: "1" },
      answer: ANSWER,
    });
    expect((await fullscreenOptions(environment, h))?.mouse).to.equal(false);
    expect(
      lines.some((l) => l.startsWith("[dev] souris laissée au terminal")),
    ).to.equal(true);
  });
});
