/**
 * L'invite du superviseur (`PromptSession`) : une commande lancée depuis
 * l'invite DIFFÈRE le rechargement tant qu'elle tourne — dit une fois, levé
 * en le disant —, `/restart` lève le report, et le manifeste des commandes
 * intégrées n'est bâti qu'au premier besoin. Lancements RÉELS : un petit
 * script tient le rôle du bin, et sort quand le test le lui dit.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ICliManifest } from "../cli/completion";
import {
  PromptSession,
  type IPromptTerminal,
} from "../service/dev/devPromptSetup";
import type { IPromptIO } from "../service/dev/promptAction";

const dirs: string[] = [];

// L'invite n'existe que sur un écran-TERMINAL (`#ownTerminal` le constate
// avant de la composer) : elle lit sa profondeur de couleur. Sous vitest, la
// sortie est un tube — on lui rend cette capacité le temps du cas, et on la
// retire ensuite si elle n'y était pas.
const hadColorDepth = "getColorDepth" in process.stdout;
beforeEach(() => {
  if (!hadColorDepth) {
    Object.defineProperty(process.stdout, "getColorDepth", {
      value: () => 8,
      configurable: true,
    });
  }
});
afterEach(() => {
  if (!hadColorDepth) Reflect.deleteProperty(process.stdout, "getColorDepth");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Un bin factice : il vit jusqu'à ce que `release` existe, puis sort en 0. */
function fakeBin(): { bin: string; release: () => void; dir: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nf-prompt-setup-"));
  dirs.push(dir);
  const bin = path.join(dir, "bin.mjs");
  const gate = path.join(dir, "release");
  writeFileSync(
    bin,
    // Filet : un cas tombé avant `release()` ne laisse pas un process vivant —
    // le dossier supprimé (afterEach) ou 30 s écoulées le font sortir.
    `import { existsSync } from "node:fs";\n` +
      `setInterval(() => {\n` +
      `  if (existsSync(${JSON.stringify(gate)})) process.exit(0);\n` +
      `  if (!existsSync(${JSON.stringify(dir)})) process.exit(1);\n` +
      `}, 20);\n` +
      `setTimeout(() => process.exit(1), 30_000).unref();\n`,
  );
  return { bin, dir, release: () => writeFileSync(gate, "") };
}

function io(): IPromptIO {
  return {
    write: () => {},
    confirm: () => Promise.reject(new Error("non")),
    suspend: () => Promise.reject(new Error("non")),
    ask: () => Promise.resolve({ action: "cancel" }),
    columns: 80,
    pendingBuild: () => null,
  };
}

/** Le report apparaît dès que le lancement est compté — après la voie en direct. */
async function deferred(prompt: PromptSession): Promise<void> {
  for (let i = 0; i < 250 && !prompt.isDeferred(); i++) await delay(20);
  expect(prompt.isDeferred()).to.equal(true);
}

function session(bin: string | undefined, dir = os.tmpdir()) {
  const lines: [string, string][] = [];
  const prompt = new PromptSession(dir, null, bin, {
    restart: () => Promise.resolve(true),
    debug: () => Promise.resolve("on" as const),
    quit: () => {},
    log: (msg, color) => void lines.push([color, msg]),
  });
  // Aucun serveur ici : la voie en direct attendrait qu'il soit prêt. Tombé,
  // tout part en sous-processus — le repli éprouvé par ces cas.
  prompt.live.crashed();
  return { prompt, lines };
}

describe("PromptSession — le report du rechargement", () => {
  it("sans lancement en cours : rien n'est différé, rien n'est dit", () => {
    const { prompt, lines } = session(undefined);
    expect(prompt.isDeferred()).to.equal(false);
    expect(lines).to.deep.equal([]);
  });

  it("sans bin connu : aucun lanceur", () => {
    expect(session(undefined).prompt.promptLauncher()).to.equal(undefined);
  });

  it("une commande lancée diffère le rechargement — dit UNE fois — puis le lève en le disant", async () => {
    const { bin, release, dir } = fakeBin();
    const { prompt, lines } = session(bin, dir);
    const launcher = prompt.promptLauncher();
    if (launcher === undefined) throw new Error("lanceur attendu");
    const run = launcher(["orm:migrate"], io(), new AbortController().signal);
    await deferred(prompt);
    expect(prompt.isDeferred()).to.equal(true);
    expect(lines).to.deep.equal([
      [
        "yellow",
        "⏸ nodefony orm:migrate lancée depuis l'invite — rechargement différé (/restart le force)",
      ],
    ]);
    release();
    expect(await run).to.equal(0);
    expect(prompt.isDeferred()).to.equal(false);
    expect(prompt.isDeferred()).to.equal(false);
    expect(lines.slice(1)).to.deep.equal([
      ["green", "▶ nodefony orm:migrate terminée — rechargement"],
    ]);
  }, 20_000);

  it("deux lancements du même nom : un seul nom annoncé, différé jusqu'au dernier", async () => {
    const first = fakeBin();
    const { prompt, lines } = session(first.bin, first.dir);
    const launcher = prompt.promptLauncher();
    if (launcher === undefined) throw new Error("lanceur attendu");
    const signal = new AbortController().signal;
    const a = launcher(["db:seed"], io(), signal);
    const b = launcher(["db:seed"], io(), signal);
    await deferred(prompt);
    expect(lines[0]?.[1]).to.equal(
      "⏸ nodefony db:seed lancée depuis l'invite — rechargement différé (/restart le force)",
    );
    first.release();
    await Promise.all([a, b]);
    expect(prompt.isDeferred()).to.equal(false);
  }, 20_000);

  it("/restart lève le report : la fin du lancement ne l'annonce plus", async () => {
    const { bin, release, dir } = fakeBin();
    const { prompt, lines } = session(bin, dir);
    const launcher = prompt.promptLauncher();
    if (launcher === undefined) throw new Error("lanceur attendu");
    const run = launcher(["build"], io(), new AbortController().signal);
    await deferred(prompt);
    prompt.clearDeferral();
    release();
    await run;
    expect(prompt.isDeferred()).to.equal(false);
    expect(lines.map(([color]) => color)).to.deep.equal(["yellow"]);
  }, 20_000);
});

describe("PromptSession — l'invite sur le terminal", () => {
  it("compose l'invite à la racine du projet, manifeste intégré bâti au premier besoin seulement", () => {
    let built = 0;
    const builtins: ICliManifest = {
      version: "0.0.0",
      globalOptions: [],
      commands: [],
    };
    const prompt = new PromptSession(
      os.tmpdir(),
      () => {
        built += 1;
        return builtins;
      },
      undefined,
      {
        restart: () => Promise.resolve(true),
        debug: () => Promise.resolve("on" as const),
        quit: () => {},
        log: () => {},
      },
    );
    const seen: {
      root?: string;
      manifest?: (() => ICliManifest | null) | undefined;
    } = {};
    const terminal: IPromptTerminal = {
      attachPrompt: (options) => {
        seen.root = options.root;
        seen.manifest = options.cliManifest;
        return () => {};
      },
      clearView: () => {},
      closeView: () => true,
      showHelp: () => {},
      openPanel: () => {},
    };
    prompt.attach(terminal);
    expect(seen.root).to.equal(os.tmpdir());
    expect(built).to.equal(0);
    seen.manifest?.();
    seen.manifest?.();
    expect(built).to.equal(1);
  });

  it("la voie en direct est la même à chaque lecture", () => {
    const { prompt } = session(undefined);
    expect(prompt.live).to.equal(prompt.live);
  });
});
