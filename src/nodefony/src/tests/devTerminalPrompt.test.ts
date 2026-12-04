/**
 * L'invite branchée dans le plein écran (#538, lot 1a) : un faux clavier, un
 * vrai émulateur (`@xterm/headless`) pour lire l'écran, et un projet jetable
 * pour l'historique.
 */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import xterm from "@xterm/headless";
import { afterAll, describe, expect, it, vi } from "vitest";
import { brandMark } from "../cli/brand";
import { DevTerminal } from "../service/dev/DevTerminal";
import {
  cliCommandAction,
  type IPromptAction,
  type IPromptIO,
  supervisorActions,
  terminalLineAction,
} from "../service/dev/promptAction";
import { buildPromptMenu } from "../service/dev/devMenuBand";
import { PROMPT_HISTORY_FILE } from "../service/dev/promptHistory";

const COLS = 60;
const ROWS = 24;
const ENTER = "\r";
const UP = "\x1b[A";
const PGUP = "\x1b[5~";
const CTRL_C = "\x03";
const ALT_2 = "\x1b2";

class FakeInput extends EventEmitter {
  /** Le dernier mode demandé — le prêt du terminal (`/term`) le rend cuit. */
  raw = false;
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
  type(bytes: string): void {
    this.emit("data", Buffer.from(bytes));
  }
}

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

const MANIFEST = {
  version: "0.0.0",
  globalOptions: [],
  commands: [
    {
      name: "build",
      aliases: [],
      description: "compile modules puis application",
      options: ["--force", "--force-all"],
      group: "GÉNÉRER ET CONSTRUIRE",
    },
    {
      name: "inspect",
      aliases: [],
      description: "l'état réel de l'application",
      options: [],
      group: "COMPRENDRE",
    },
  ],
};

function prompted(
  mouse = false,
  columns = COLS,
  rows = ROWS,
  menu = false,
  extra: readonly IPromptAction[] = [],
  copy?: (text: string) => Promise<string>,
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nf-dev-prompt-"));
  roots.push(root);
  const written: string[] = [];
  const stdout = {
    columns,
    rows,
    write: (chunk: string | Uint8Array): boolean => {
      written.push(String(chunk));
      return true;
    },
  };
  const input = new FakeInput();
  const quit = vi.fn();
  const terminal = new DevTerminal({
    stdout,
    color: false,
    charset: "unicode",
    mark: brandMark("unicode", false),
    fullscreen: {
      input,
      synchronized: false,
      onQuit: quit,
      mouse,
      ...(copy === undefined ? {} : { copy }),
    },
  });
  const verbs = {
    restart: vi.fn(async () => true),
    debug: vi.fn(async () => "on" as const),
    clear: vi.fn(),
    close: vi.fn(() => terminal.closeView()),
    help: vi.fn(() => terminal.showHelp()),
    quit: vi.fn(),
    status: vi.fn(async () => {}),
  };
  const detach = terminal.attachPrompt({
    root,
    actions: [
      ...supervisorActions(verbs),
      ...extra,
      cliCommandAction(() => MANIFEST),
    ],
    ...(menu
      ? {
          menu: () =>
            buildPromptMenu({
              manifest: MANIFEST,
              inspectSubjects: { routes: { summary: "les routes montées" } },
            }),
        }
      : {}),
  });
  return { root, written, input, quit, terminal, verbs, detach };
}

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 40));

async function screen(
  written: readonly string[],
  cols = COLS,
  rows = ROWS,
): Promise<string[]> {
  const term = new xterm.Terminal({
    cols,
    rows,
    allowProposedApi: true,
  });
  await new Promise<void>((resolve) => term.write(written.join(""), resolve));
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    lines.push(buf.getLine(buf.baseY + i)?.translateToString(true) ?? "");
  }
  term.dispose();
  return lines;
}

describe("plein écran — l'invite (#538)", () => {
  it("en bas : un filet, puis l'invite VIDE — rien que le curseur, aucun texte d'exemple", async () => {
    const { written, terminal } = prompted();
    await nextFrame();
    const lines = await screen(written);
    expect(lines.at(-2)).to.equal("─".repeat(COLS - 1));
    expect(lines.at(-1)).to.equal("❯ ");
    // Le curseur est montré, sur la colonne après le signe.
    expect(written.join("")).to.contain(`\x1b[${ROWS};3H\x1b[?25h`);
    terminal.close();
  });

  it("Entrée lance le verbe, l'écho passe au journal, la saisie part à l'historique du projet", async () => {
    const { root, written, input, terminal, verbs } = prompted();
    input.type("/clear" + ENTER);
    await nextFrame();
    expect(verbs.clear).toHaveBeenCalledTimes(1);
    const lines = await screen(written);
    expect(lines.some((line) => line === "❯ /clear")).to.equal(true);
    await terminal.flushPrompt();
    const saved = fs.readFileSync(path.join(root, PROMPT_HISTORY_FILE), "utf8");
    expect(saved).to.contain('"t":"/clear"');
    terminal.close();
  });

  it("l'écho d'une saisie ne montre pas en clair un secret passé en drapeau", async () => {
    const { written, input, terminal } = prompted();
    input.type("/nope --password hunter2" + ENTER);
    await nextFrame();
    const lines = await screen(written);
    expect(lines.some((line) => line === "❯ /nope --password ***")).to.equal(
      true,
    );
    expect(lines.some((line) => line.includes("hunter2"))).to.equal(false);
    terminal.close();
  });

  it("une saisie inconnue le dit, sans rien lancer ; un verbe sans `/` n'est pas le verbe", async () => {
    const { written, input, terminal, verbs } = prompted();
    input.type("/frobnicate now" + ENTER);
    await nextFrame();
    input.type("clear" + ENTER);
    await nextFrame();
    const lines = await screen(written);
    expect(
      lines.some((l) => l.startsWith("commande inconnue : /frobnicate")),
    ).to.equal(true);
    expect(
      lines.some((l) => l.startsWith("les commandes commencent par « / »")),
    ).to.equal(true);
    expect(verbs.clear).not.toHaveBeenCalled();
    terminal.close();
  });

  it("↑ rappelle la saisie précédente et ne fait PAS défiler le journal ; PgUp, si", async () => {
    const { input, terminal } = prompted();
    for (let i = 0; i < 40; i++)
      terminal.ingest("server", "out", `ligne ${i}\n`);
    input.type("/clear" + ENTER);
    await terminal.flushPrompt();
    input.type(UP);
    expect(terminal.anchor).to.equal(null);
    await nextFrame();
    // Rien à rappeler de plus ancien : ↑ reste à l'invite.
    input.type(UP);
    expect(terminal.anchor).to.equal(null);
    input.type(PGUP);
    expect(terminal.anchor).to.not.equal(null);
    terminal.close();
  });

  it("↑ après un envoi montre la saisie rappelée sur l'invite", async () => {
    const { written, input, terminal } = prompted();
    input.type("/clear" + ENTER);
    await terminal.flushPrompt();
    input.type(UP);
    await nextFrame();
    const lines = await screen(written);
    expect(lines.at(-1)).to.equal("❯ /clear");
    terminal.close();
  });

  it("Ctrl+C efface une saisie ; sur une invite vide, le PREMIER prévient, le second arrête", async () => {
    const { written, input, quit, terminal } = prompted();
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    input.type("rest" + CTRL_C);
    expect(quit).not.toHaveBeenCalled();
    await nextFrame();
    const lines = await screen(written);
    expect(lines.some((l) => l === "❯ ")).to.equal(true);
    input.type(CTRL_C);
    expect(quit).not.toHaveBeenCalled();
    await nextFrame();
    expect((await screen(written)).join("\n")).to.contain(
      "Ctrl+C encore pour arrêter le serveur",
    );
    input.type(CTRL_C);
    expect(quit).toHaveBeenCalledTimes(1);
    terminal.close();
  });

  it("Ctrl+D : dans une saisie, efface le caractère sous le curseur ; sur une invite vide, arrête au PREMIER appui", async () => {
    const { written, input, quit, terminal } = prompted();
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    input.type("ab\x1b[D\x04");
    expect(quit).not.toHaveBeenCalled();
    await nextFrame();
    expect((await screen(written)).some((l) => l === "❯ a")).to.equal(true);
    input.type("\x7f\x04");
    expect(quit).toHaveBeenCalledTimes(1);
    terminal.close();
  });

  it("le second Ctrl+C après le délai ne fait que prévenir à nouveau", () => {
    const { input, quit, terminal } = prompted();
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(1_000_000);
      input.type(CTRL_C);
      now.mockReturnValue(1_000_000 + 2_500);
      input.type(CTRL_C);
      expect(quit).not.toHaveBeenCalled();
      now.mockReturnValue(1_000_000 + 3_000);
      input.type(CTRL_C);
      expect(quit).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
      terminal.close();
    }
  });

  it("`?` ouvre l'aide sur une invite vide, et s'écrit dans une saisie", async () => {
    const { written, input, terminal } = prompted();
    input.type("a?");
    expect(terminal.band).to.equal(null);
    input.type(CTRL_C + "?");
    expect(terminal.band).to.not.equal(null);
    await nextFrame();
    const lines = await screen(written);
    expect(lines.join("\n")).to.contain("historique de l'invite");
    terminal.close();
  });

  it("une bande ouverte garde le clavier AVANT l'invite (D9) : `q` ferme l'aide, il ne s'écrit pas", async () => {
    const { written, input, terminal } = prompted();
    input.type("?");
    expect(terminal.band).to.not.equal(null);
    input.type("q");
    expect(terminal.band).to.equal(null);
    await nextFrame();
    expect((await screen(written)).at(-1)).to.equal("❯ ");
    terminal.close();
  });

  it("un brouillon par onglet : changer d'onglet ne le perd pas", async () => {
    const { written, input, terminal } = prompted();
    terminal.ingest("server", "out", "prêt\n");
    terminal.addView({ id: "run:1", title: "run", channels: "run:1" });
    input.type("brouillon");
    input.type(ALT_2);
    await nextFrame();
    expect((await screen(written)).at(-1)).to.equal("❯ ");
    input.type("\x1b1");
    await nextFrame();
    expect((await screen(written)).at(-1)).to.equal("❯ brouillon");
    terminal.close();
  });

  it("action en vol : Ctrl+C l'interrompt SANS compter pour l'arrêt ; qui l'ignore n'empêche pas d'arrêter", async () => {
    const { input, quit, terminal, verbs } = prompted();
    verbs.restart.mockImplementation(() => new Promise<boolean>(() => {}));
    input.type("/restart" + ENTER);
    await nextFrame();
    input.type(CTRL_C);
    expect(quit).not.toHaveBeenCalled();
    // Le premier a interrompu : le deuxième ne fait que prévenir — un
    // « Ctrl+C Ctrl+C » réflexe pour couper une commande ne tue plus tout.
    input.type(CTRL_C);
    expect(quit).not.toHaveBeenCalled();
    // L'action ignore le signal : elle ne prend pas le terminal en otage.
    input.type(CTRL_C);
    expect(quit).toHaveBeenCalledTimes(1);
    terminal.close();
  });

  it("l'écho d'un long collage montre son étiquette, pas son texte", async () => {
    const { written, input, terminal } = prompted();
    input.type(`\x1b[200~l1\nl2\nl3\nl4\nl5\nl6\x1b[201~${ENTER}`);
    await nextFrame();
    const lines = await screen(written);
    expect(lines.some((l) => l === "❯ [Collé #1 · 6 lignes]")).to.equal(true);
    expect(lines.some((l) => l === "l3")).to.equal(false);
    terminal.close();
  });

  it("clearView vide l'onglet AFFICHÉ, quel qu'il soit", async () => {
    const { written, input, terminal } = prompted();
    terminal.ingest("server", "out", "prêt\n");
    terminal.addView({ id: "run:1", title: "run", channels: "run:1" });
    terminal.ingest("run:1", "out", "sortie de run\n");
    input.type(ALT_2);
    await nextFrame();
    expect((await screen(written)).some((l) => l === "sortie de run")).to.equal(
      true,
    );
    terminal.clearView();
    await nextFrame();
    expect((await screen(written)).some((l) => l === "sortie de run")).to.equal(
      false,
    );
    terminal.close();
  });

  it("l'écho et la sortie de l'invite restent dans l'onglet qui a le focus, pas dans « serveur »", async () => {
    const { written, input, terminal } = prompted();
    terminal.ingest("server", "out", "prêt\n");
    terminal.addView({ id: "run:1", title: "run", channels: "run:1" });
    input.type(ALT_2);
    await nextFrame();
    input.type("/frobnicate" + ENTER);
    await nextFrame();
    const focused = await screen(written);
    expect(focused.some((l) => l === "❯ /frobnicate")).to.equal(true);
    expect(
      focused.some((l) => l.startsWith("commande inconnue : /frobnicate")),
    ).to.equal(true);
    input.type("\x1b1");
    await nextFrame();
    const server = await screen(written);
    expect(server.some((l) => l === "prêt")).to.equal(true);
    expect(server.some((l) => l === "❯ /frobnicate")).to.equal(false);
    expect(server.some((l) => l.startsWith("commande inconnue"))).to.equal(
      false,
    );
    terminal.close();
  });

  it("souris captée : un clic sur un onglet le montre, invite branchée", async () => {
    const { written, input, terminal } = prompted(true);
    terminal.ingest("server", "out", "prêt\n");
    terminal.addView({ id: "run:1", title: "run", channels: "run:1" });
    terminal.ingest("run:1", "out", "sortie de run\n");
    await nextFrame();
    const lines = await screen(written);
    const row = lines.findIndex(
      (l) => l.includes("run") && l.includes("serveur"),
    );
    expect(row, lines.join("\n")).to.be.greaterThan(-1);
    const column = (lines[row] ?? "").indexOf("run") + 1;
    input.type(`\x1b[<0;${column};${row + 1}M\x1b[<0;${column};${row + 1}m`);
    await nextFrame();
    expect(terminal.activeView).to.equal("run:1");
    terminal.close();
  });

  it("souris captée, décor réel (120×30, barre d'état, journal plein) : le clic montre l'onglet", async () => {
    const { written, input, terminal } = prompted(true, 120, 30);
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    for (let i = 0; i < 80; i++)
      terminal.ingest("server", "out", `ligne ${i}\n`);
    terminal.ingest("vite:app", "out", "vite prêt\n");
    await nextFrame();
    const lines = await screen(written, 120, 30);
    const row = lines.findIndex(
      (l) => l.includes("serveur") && l.includes("vite"),
    );
    expect(row, lines.join("\n")).to.be.greaterThan(-1);
    const column = (lines[row] ?? "").indexOf("vite") + 1;
    input.type(`\x1b[<0;${column};${row + 1}M\x1b[<0;${column};${row + 1}m`);
    await nextFrame();
    expect(terminal.activeView, lines.join("\n")).to.equal("vite");
    terminal.close();
  });

  it("souris NON captée (iTerm2 sans « mouse reporting ») : un cran de molette — une rafale de flèches — défile le journal, pas l'historique", async () => {
    const { input, terminal } = prompted();
    for (let i = 0; i < 40; i++)
      terminal.ingest("server", "out", `ligne ${i}\n`);
    input.type("/clear" + ENTER);
    await terminal.flushPrompt();
    // Un cran traduit par le terminal : trois flèches dans UN paquet.
    input.type(UP + UP + UP);
    expect(terminal.anchor).to.not.equal(null);
    await nextFrame();
    // La flèche suivante, tapée seule, défile encore : le focus est au journal.
    const before = terminal.anchor;
    input.type(UP);
    expect(terminal.anchor).to.not.deep.equal(before);
    terminal.close();
  });

  it("focus : la frappe le rend à l'invite, ↑ y rappelle l'historique ; curseur masqué quand il est au journal", async () => {
    const { written, input, terminal } = prompted();
    for (let i = 0; i < 200; i++)
      terminal.ingest("server", "out", `ligne ${i}\n`);
    input.type("/clear" + ENTER);
    await terminal.flushPrompt();
    input.type(PGUP);
    await nextFrame();
    const hidden = written.length;
    input.type(UP);
    await nextFrame();
    expect(written.slice(hidden).join("")).to.not.contain("\x1b[?25h");
    input.type("x");
    await nextFrame();
    expect(written.slice(hidden).join("")).to.contain("\x1b[?25h");
    // Saisie « x » : rien ne la prolonge, ↑ reste à l'invite.
    input.type(CTRL_C + UP);
    await nextFrame();
    expect((await screen(written)).at(-1)).to.equal("❯ /clear");
    terminal.close();
  });

  it("souris captée : un clic dans le journal y met le focus, un clic sur l'invite l'y rend", async () => {
    const { written, input, terminal } = prompted(true);
    for (let i = 0; i < 40; i++)
      terminal.ingest("server", "out", `ligne ${i}\n`);
    input.type("/clear" + ENTER);
    await terminal.flushPrompt();
    await nextFrame();
    // Clic au milieu du journal, relâché aussitôt.
    input.type("\x1b[<0;5;5M\x1b[<0;5;5m");
    input.type(UP);
    expect(terminal.anchor).to.not.equal(null);
    // Clic sur la ligne de l'invite (la dernière).
    input.type(`\x1b[<0;5;${ROWS}M\x1b[<0;5;${ROWS}m`);
    input.type(UP);
    await nextFrame();
    expect((await screen(written)).at(-1)).to.equal("❯ /clear");
    terminal.close();
  });

  it("capture demandée mais molette reçue en flèches : le refus du terminal est DIT, une fois", async () => {
    const { written, input, terminal } = prompted(true, 120, 30);
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    for (let i = 0; i < 80; i++)
      terminal.ingest("server", "out", `ligne ${i}\n`);
    input.type(UP + UP + UP);
    await nextFrame();
    const text = (await screen(written, 120, 30)).join("\n");
    expect(text).to.contain("le terminal ne rapporte pas la souris");
    terminal.close();
  });

  it("souris rapportée : aucun avertissement, même sur une rafale de flèches", async () => {
    const { written, input, terminal } = prompted(true, 120, 30);
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    input.type("\x1b[<64;5;5M");
    input.type(UP + UP + UP);
    await nextFrame();
    const text = (await screen(written, 120, 30)).join("\n");
    expect(text).to.not.contain("le terminal ne rapporte pas la souris");
    terminal.close();
  });

  it("souris captée : glisser sur la saisie de l'invite la copie ; double clic = le mot, chemin compris", async () => {
    const copy = vi.fn(async () => "copié");
    const { written, input, terminal } = prompted(
      true,
      COLS,
      ROWS,
      false,
      [],
      copy,
    );
    input.type("/nodefony security:user:list");
    await nextFrame();
    expect((await screen(written)).at(-1)).to.equal(
      "❯ /nodefony security:user:list",
    );
    // « ❯ » et un blanc : la saisie commence colonne 3.
    input.type(`\x1b[<0;3;${ROWS}M\x1b[<32;11;${ROWS}M\x1b[<0;11;${ROWS}m`);
    await nextFrame();
    expect(copy).toHaveBeenCalledWith("/nodefony");
    expect(written.join("")).to.contain("\x1b[7m");
    input.type(
      `\x1b[<0;16;${ROWS}M\x1b[<0;16;${ROWS}m\x1b[<0;16;${ROWS}M\x1b[<0;16;${ROWS}m`,
    );
    await nextFrame();
    expect(copy).toHaveBeenLastCalledWith("security:user:list");
    // Un simple clic ne copie rien, et la saisie reste intacte.
    copy.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 600));
    input.type(`\x1b[<0;5;${ROWS}M\x1b[<0;5;${ROWS}m`);
    await nextFrame();
    expect(copy).not.toHaveBeenCalled();
    expect((await screen(written)).at(-1)).to.equal(
      "❯ /nodefony security:user:list",
    );
    terminal.close();
  });

  it("souris captée : glisser au-delà de la saisie s'arrête à son dernier caractère", async () => {
    const copy = vi.fn(async () => "copié");
    const { written, input, terminal } = prompted(
      true,
      COLS,
      ROWS,
      false,
      [],
      copy,
    );
    input.type("/status now");
    await nextFrame();
    await screen(written);
    // « ❯ /status » finit colonne 9, l'espace est en 10 : « now » part de 11.
    input.type(`\x1b[<0;11;${ROWS}M\x1b[<32;40;${ROWS}M\x1b[<0;40;${ROWS}m`);
    await nextFrame();
    expect(copy).toHaveBeenCalledWith("now");
    terminal.close();
  });

  it("retirée, l'invite rend la place et les touches au journal", async () => {
    const { input, terminal, detach } = prompted();
    for (let i = 0; i < 40; i++)
      terminal.ingest("server", "out", `ligne ${i}\n`);
    detach();
    input.type(UP);
    expect(terminal.anchor).to.not.equal(null);
    terminal.close();
  });
});

describe("plein écran — le panneau à rubriques (#538, D9)", () => {
  const RIGHT = "\x1b[C";
  const LEFT = "\x1b[D";
  const ESC = "\x1b";
  const panel = (value = "un", module = "chargé") => ({
    id: "status",
    label: "status",
    pages: [
      {
        title: "Serveur",
        rows: [{ kind: "entry" as const, key: "état", value }],
      },
      {
        title: "Modules",
        rows: [{ kind: "entry" as const, key: "http", value: module }],
      },
    ],
  });

  it("s'ouvre dans un onglet à la volée, à la place du journal ; Échap le referme", async () => {
    const { written, input, terminal } = prompted();
    terminal.ingest("server", "out", "prêt\n");
    terminal.openPanel(panel());
    await nextFrame();
    let lines = await screen(written);
    expect(lines.slice(0, 3)).to.deep.equal([
      " Serveur   Modules ",
      "─".repeat(COLS - 1),
      "  état  un",
    ]);
    expect(lines).to.include("←→ rubrique · Échap fermer");
    expect(lines).to.include("⢎⢎⢎  1 serveur ·1 ┃[2 status]│");
    expect(lines.some((l) => l.includes("prêt"))).to.equal(false);
    // Un Échap seul attend la fin du délai d'ambiguïté du décodeur : on attend
    // le FAIT (journal revenu), jamais une durée — un runner lent la dépasse.
    input.type(ESC);
    await vi.waitFor(async () => {
      const shown = await screen(written);
      expect(shown.some((l) => l.includes("prêt"))).to.equal(true);
    });
    lines = await screen(written);
    expect(lines.some((l) => l.includes("prêt"))).to.equal(true);
    expect(lines.some((l) => l.includes("2 status"))).to.equal(false);
    terminal.close();
  });

  it("→ change de rubrique sur une saisie vide ; dès qu'on tape, ←→ reviennent à l'éditeur", async () => {
    const { written, input, terminal } = prompted();
    terminal.openPanel(panel());
    input.type(RIGHT);
    await nextFrame();
    expect(await screen(written)).to.include("  http  chargé");
    input.type("ab" + LEFT + LEFT + "c");
    await nextFrame();
    const lines = await screen(written);
    expect(lines.at(-1)).to.equal("❯ cab");
    expect(lines).to.include("  http  chargé");
    terminal.close();
  });

  it("rouvert sous le même identifiant : un seul onglet, contenu remplacé, rubrique gardée", async () => {
    const { written, input, terminal } = prompted();
    terminal.openPanel(panel("un"));
    input.type(RIGHT);
    terminal.openPanel(panel("deux", "rechargé"));
    await nextFrame();
    const lines = await screen(written);
    expect(lines).to.include("  http  rechargé");
    expect(lines.filter((l) => l.includes("status]"))).to.have.length(1);
    terminal.close();
  });

  it("/help ouvre l'aide COMPLÈTE en panneau ; ? garde la bande des gestes", async () => {
    const { written, input, terminal } = prompted();
    input.type("/help" + ENTER);
    await nextFrame();
    let lines = await screen(written);
    expect(lines[0]).to.equal(" Invite   CLI ");
    expect(lines).to.include("Commandes de l'invite");
    expect(lines.some((l) => l.includes("[2 aide]"))).to.equal(true);
    input.type("\x1b");
    // Échap seul : attendre que le panneau soit FERMÉ, pas une durée.
    await vi.waitFor(async () => {
      const shown = await screen(written);
      expect(shown.some((l) => l.includes("[2 aide]"))).to.equal(false);
    });
    input.type("?");
    await nextFrame();
    lines = await screen(written);
    expect(lines.some((l) => l.startsWith(" Gestes"))).to.equal(true);
    expect(lines.some((l) => l.includes("aide]"))).to.equal(false);
    terminal.close();
  });
});

describe("plein écran — la bande /nodefony (#538, D9, D10)", () => {
  const BACKSPACE = "\x7f";
  const ESCAPE = "\x1b";
  const CTRL_U = "\x15";
  const withMenu = () => prompted(false, COLS, ROWS, true);

  it("« / » l'ouvre au-dessus de l'invite ; Retour arrière jusqu'au vide la referme", async () => {
    const { written, input, terminal } = withMenu();
    input.type("/");
    expect(terminal.band).to.not.equal(null);
    await nextFrame();
    const lines = await screen(written);
    expect(
      lines.some((l) => l.startsWith("── /nodefony · ↑↓ choisir")),
    ).to.equal(true);
    expect(lines.some((l) => l.startsWith("    ▸ /status"))).to.equal(true);
    input.type(BACKSPACE);
    expect(terminal.band).to.equal(null);
    terminal.close();
  });

  it("sans menu fourni : aucune bande", () => {
    const { input, terminal } = prompted();
    input.type("/");
    expect(terminal.band).to.equal(null);
    terminal.close();
  });

  it("Entrée lance l'entrée choisie : « /cle » envoie /clear, la bande se referme", async () => {
    const { written, input, terminal, verbs } = withMenu();
    // « /cl » prolonge /clear ET /close : Entrée n'y choisit pas à notre place.
    input.type("/cl" + ENTER);
    await nextFrame();
    expect(verbs.clear).not.toHaveBeenCalled();
    expect(verbs.close).not.toHaveBeenCalled();
    input.type("\x15/cle" + ENTER);
    await nextFrame();
    expect(verbs.clear).toHaveBeenCalledTimes(1);
    expect(terminal.band).to.equal(null);
    expect((await screen(written)).some((l) => l === "❯ /clear")).to.equal(
      true,
    );
    terminal.close();
  });

  it("Échap la retire tant que la saisie reste sous « / » ; vidée, « / » la rouvre", async () => {
    const { input, terminal } = withMenu();
    input.type("/c");
    input.type(ESCAPE);
    // Échap seul : attendre la bande RETIRÉE, pas une durée.
    await vi.waitFor(() => expect(terminal.band).to.equal(null));
    input.type("l");
    expect(terminal.band).to.equal(null);
    input.type(CTRL_U);
    input.type("/");
    expect(terminal.band).to.not.equal(null);
    terminal.close();
  });

  it("« /nodefony insp » + Entrée ouvre les sujets d'inspect ; Entrée lance le choisi", async () => {
    const { written, input, terminal } = withMenu();
    input.type("/nodefony insp" + ENTER);
    await nextFrame();
    expect(terminal.band).to.not.equal(null);
    expect(
      (await screen(written)).some((l) => l.includes("Inspecter quoi ?")),
    ).to.equal(true);
    input.type(ENTER);
    await nextFrame();
    const lines = await screen(written);
    expect(lines.some((l) => l === "❯ /nodefony inspect routes")).to.equal(
      true,
    );
    expect(lines.some((l) => l.includes("ne se lance pas depuis"))).to.equal(
      true,
    );
    terminal.close();
  });

  it("passé la commande, la bande s'efface : Entrée envoie la ligne ENTIÈRE, options comprises", async () => {
    const { written, input, terminal } = withMenu();
    input.type("/nodefony build --f");
    expect(terminal.band).to.equal(null);
    input.type(ENTER);
    await nextFrame();
    expect(
      (await screen(written)).some((l) => l === "❯ /nodefony build --f"),
    ).to.equal(true);
    terminal.close();
  });
});

describe("plein écran — Tab et Ctrl+R (#538, D11, D12)", () => {
  const TAB = "\t";
  const CTRL_R = "\x12";
  const ESCAPE = "\x1b";
  const promptLine = async (
    written: readonly string[],
    cols = COLS,
    rows = ROWS,
  ) =>
    (await screen(written, cols, rows)).find((l) => l.startsWith("❯ ")) ?? "";

  it("Tab complète une option par computeCompletions ; la bande reste effacée", async () => {
    const { written, input, terminal } = prompted(false, 120, 30, true);
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    input.type("/nodefony build --fo");
    input.type(TAB);
    await nextFrame();
    // Deux candidats : leur début commun, sans blanc.
    expect(await promptLine(written, 120, 30)).to.equal(
      "❯ /nodefony build --force",
    );
    expect(terminal.band).to.equal(null);
    input.type(TAB);
    await nextFrame();
    // Le début commun n'avance plus : Tab MONTRE les propositions.
    expect(terminal.band).to.not.equal(null);
    expect(
      (await screen(written, 120, 30)).some((l) => l === "  --force-all"),
    ).to.equal(true);
    input.type("-");
    await nextFrame();
    expect(terminal.band).to.not.equal(null);
    input.type(TAB);
    await nextFrame();
    // Un seul choix : un blanc derrière, comme le shell ; la bande se ferme.
    expect(await promptLine(written, 120, 30)).to.equal(
      "❯ /nodefony build --force-all ",
    );
    expect(terminal.band).to.equal(null);
    terminal.close();
  });

  it("« /nodefon » + Tab complète LE MOT, comme un shell — jamais une commande choisie au hasard", async () => {
    const { written, input, terminal } = prompted(false, 120, 30, true);
    input.type("/nodefon");
    expect(terminal.band).to.not.equal(null);
    input.type(TAB);
    await nextFrame();
    expect(await promptLine(written, 120, 30)).to.equal("❯ /nodefony ");
    // « b » filtre la bande ; Tab écrit la seule qui reste.
    input.type("b" + TAB);
    await nextFrame();
    expect(await promptLine(written, 120, 30)).to.equal("❯ /nodefony build ");
    terminal.close();
  });

  it("plus rien à compléter : Tab PARCOURT la bande /nodefony — une seule liste, jamais deux", async () => {
    const { written, input, terminal } = prompted(false, 120, 30, true);
    input.type("/nodefony ");
    const band = terminal.band;
    input.type(TAB);
    await nextFrame();
    const first = await promptLine(written, 120, 30);
    expect(first).to.match(/^❯ \/nodefony (build|inspect)$/);
    // La même bande, pas une seconde liste par-dessus.
    expect(terminal.band).to.equal(band);
    const lines = await screen(written, 120, 30);
    expect(lines.some((l) => l.startsWith("── Tab ·"))).to.equal(false);
    input.type(TAB);
    await nextFrame();
    const second = await promptLine(written, 120, 30);
    expect(second).to.match(/^❯ \/nodefony (build|inspect)$/);
    expect(second).to.not.equal(first);
    input.type("\x1b[Z");
    await nextFrame();
    expect(await promptLine(written, 120, 30)).to.equal(first);
    terminal.close();
  });

  it("dans une bande ouverte, ↓ redessine TOUT DE SUITE — pas à l'évènement suivant", async () => {
    const { written, input, terminal } = prompted(false, 120, 30, true);
    input.type("/nodefony build ");
    input.type(TAB);
    await nextFrame();
    await nextFrame();
    expect(
      (await screen(written, 120, 30)).some((l) => l === "▸ --force"),
    ).to.equal(true);
    input.type("\x1b[B");
    await nextFrame();
    expect(
      (await screen(written, 120, 30)).some((l) => l === "▸ --force-all"),
    ).to.equal(true);
    terminal.close();
  });

  it("Tab : une réponse tardive porte son détail (« posée ») jusqu'à la bande", async () => {
    const probe: IPromptAction = {
      id: "probe",
      matches: (input) => input.startsWith("/probe"),
      complete: async (prefix) =>
        prefix === "/probe "
          ? [
              { text: "/probe NF_A", detail: "posée" },
              { text: "/probe NF_BB", detail: "absente — requise" },
            ]
          : [],
      run: async () => 0,
    };
    const { written, input, terminal } = prompted(false, 120, 30, false, [
      probe,
    ]);
    input.type("/probe ");
    input.type(TAB);
    await new Promise((resolve) => setImmediate(resolve));
    await nextFrame();
    const lines = await screen(written, 120, 30);
    expect(lines).to.include("▸ NF_A   posée");
    expect(lines).to.include("  NF_BB  absente — requise");
    terminal.close();
  });

  it("mot en cours VIDE : Tab montre les propositions, n'en écrit aucune ; la frappe qui n'en laisse plus aucune la ferme", async () => {
    const { written, input, terminal } = prompted(false, 120, 30, true);
    input.type("/nodefony build ");
    input.type(TAB);
    await nextFrame();
    // La saisie reste telle quelle : aucune proposition écrite à l’aveugle.
    expect(await promptLine(written, 120, 30)).to.equal("❯ /nodefony build ");
    const lines = await screen(written, 120, 30);
    expect(lines.some((l) => l.startsWith("── Tab · 2 propositions"))).to.equal(
      true,
    );
    expect(lines.some((l) => l === "▸ --force")).to.equal(true);
    input.type("x");
    expect(terminal.band).to.equal(null);
    terminal.close();
  });

  it("bande retirée par Échap : Tab complète le verbe ; rien à compléter, la barre le dit", async () => {
    const { written, input, terminal } = prompted(false, 120, 30, true);
    // La barre d’état porte les messages passagers.
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    input.type("/res");
    input.type(ESCAPE);
    // Échap seul : attendre la bande RETIRÉE, pas une durée.
    await vi.waitFor(() => expect(terminal.band).to.equal(null));
    input.type(TAB);
    await nextFrame();
    expect(await promptLine(written, 120, 30)).to.equal("❯ /restart ");
    input.type("\x15zz" + TAB);
    await nextFrame();
    expect((await screen(written, 120, 30)).join("\n")).to.contain(
      "Tab : rien à compléter",
    );
    terminal.close();
  });

  it("Ctrl+R cherche dans l'historique ; Entrée REPREND la saisie sans la relancer", async () => {
    const { written, input, terminal, verbs } = prompted();
    input.type("/clear" + ENTER);
    input.type("/restart" + ENTER);
    input.type(CTRL_R);
    expect(terminal.band).to.not.equal(null);
    input.type("cl");
    await nextFrame();
    expect(
      (await screen(written)).some((l) => l.startsWith("▸ /clear")),
    ).to.equal(true);
    input.type(ENTER);
    expect(terminal.band).to.equal(null);
    expect(verbs.clear).toHaveBeenCalledTimes(1);
    await nextFrame();
    expect(await promptLine(written)).to.equal("❯ /clear");
    input.type(ENTER);
    expect(verbs.clear).toHaveBeenCalledTimes(2);
    terminal.close();
  });
});

/**
 * Une commande pilotée par le test : `/fake <titre>` ouvre l'onglet `<titre>`,
 * et ne finit que quand le test le dit — ou quand on l'interrompt (130).
 */
function launcher() {
  const runs: {
    input: string;
    io: IPromptIO;
    signal: AbortSignal;
    done: (code: number) => void;
  }[] = [];
  const action: IPromptAction = {
    id: "fake",
    matches: (input) => /^\/fake(\s|$)/.test(input.trim()),
    tabTitle: (input) => input.trim().split(/\s+/)[1] ?? "fake",
    run: (input, io, signal) =>
      new Promise<number>((resolve) => {
        runs.push({ input, io, signal, done: resolve });
        signal.addEventListener("abort", () => resolve(130), { once: true });
      }),
  };
  return { action, runs };
}

describe("plein écran — un lancement, son onglet (#538, lot 2a)", () => {
  const ALT_1 = "\x1b1";
  /**
   * Attente au-delà du délai d'Échap : un Échap seul n'est rendu qu'après un
   * court silence. Elle RYTHME une saisie, elle ne conclut jamais un test.
   */
  const pastEscape = (): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, 120));
  const tabs = (lines: readonly string[]): string =>
    lines.find((l) => l.includes("1 serveur")) ?? "";
  /** Sous charge, un rendu se fait attendre bien plus que 40 ms (#1083). */
  const WAIT = { timeout: 5000, interval: 20 };

  /**
   * Le lancement n° `index + 1`, attendu comme un FAIT : `runs[0]?.done(2)`
   * sur un lancement pas encore enregistré ne faisait RIEN, sans le dire, et
   * l'échec tombait plus loin sur un onglet resté « en cours » (#1083).
   */
  const launched = async (
    runs: ReturnType<typeof launcher>["runs"],
    index = 0,
  ): Promise<ReturnType<typeof launcher>["runs"][number]> => {
    await vi.waitFor(() => {
      if (runs.length <= index)
        throw new Error(
          `lancement n° ${index + 1} absent : ${runs.length} enregistré(s)`,
        );
    }, WAIT);
    const run = runs[index];
    if (run === undefined)
      throw new Error(`lancement n° ${index + 1} introuvable`);
    return run;
  };

  /**
   * L'écran, relu jusqu'à ce que `check` y passe : le rendu est un fait
   * observable, pas un délai deviné. Une ABSENCE ne s'y attend jamais seule —
   * elle passerait avant que l'écran ait changé ; elle accompagne un témoin.
   */
  const rendered = async (
    written: readonly string[],
    check: (lines: string[]) => void,
    cols = COLS,
  ): Promise<string[]> => {
    let lines: string[] = [];
    await vi.waitFor(async () => {
      lines = await screen(written, cols);
      check(lines);
    }, WAIT);
    return lines;
  };

  it("addView sans canal : la poignée écrit dans le canal au nom de l'onglet", async () => {
    const { written, input, terminal } = prompted();
    const handle = terminal.addView({ id: "agent:1", title: "agent" });
    expect(handle.channel).to.equal("agent:1");
    handle.write("bonjour\n");
    input.type(ALT_2);
    await rendered(written, (l) => expect(l).to.contain("bonjour"));
    handle.close();
    handle.write("après\n");
    // Témoin : l'onglet fermé a quitté l'écran (seul, serveur n'a plus de
    // barre d'onglets) — il y était, son départ est un changement observable.
    const after = await rendered(written, (l) =>
      expect(l.some((x) => x.includes("agent"))).to.equal(false),
    );
    expect(terminal.activeView).to.equal("server");
    expect(after).to.not.contain("après");
    terminal.close();
  });

  it("une action qui a son onglet l'ouvre, le montre, y garde écho et sortie ; ✓ à la fin", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    terminal.ingest("server", "out", "prêt\n");
    input.type("/fake build" + ENTER);
    const run = await launched(runs);
    expect(runs).to.have.length(1);
    run.io.write("compilé\n");
    let lines = await rendered(written, (l) => {
      expect(l).to.contain("❯ /fake build");
      expect(l).to.contain("compilé");
      expect(tabs(l)).to.contain("build");
    });
    expect(lines).to.not.contain("prêt");
    run.done(0);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✓ \d+ build/));
    input.type(ALT_1);
    lines = await rendered(written, (l) => expect(l).to.contain("prêt"));
    expect(lines).to.not.contain("compilé");
    expect(lines).to.not.contain("❯ /fake build");
    terminal.close();
  });

  it("un code non nul marque ✗", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake build" + ENTER);
    (await launched(runs)).done(2);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✗ \d+ build/));
    terminal.close();
  });

  it("une action par onglet : sa relance refusée tant qu'elle tourne, le reste libre — /status pendant un build", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal, verbs } = prompted(
      false,
      COLS,
      ROWS,
      false,
      [action],
    );
    // La barre d’état porte les messages passagers.
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    input.type("/fake build" + ENTER);
    await launched(runs);
    input.type("/fake build" + ENTER);
    // La saisie refusée reste dans le tampon : l'écho du lancement, et elle.
    await rendered(written, (l) => {
      expect(l.join("\n")).to.contain("une commande tourne encore");
      expect(l.filter((x) => x === "❯ /fake build")).to.have.length(2);
    });
    expect(runs).to.have.length(1);
    input.type("\x15");
    input.type(ALT_1);
    expect(terminal.activeView).to.equal("server");
    input.type("/status" + ENTER);
    await vi.waitFor(() => expect(verbs.status).toHaveBeenCalledTimes(1), WAIT);
    input.type("/fake test" + ENTER);
    await launched(runs, 1);
    await rendered(written, (l) => expect(tabs(l)).to.contain("test"));
    expect(runs).to.have.length(2);
    terminal.close();
  });

  it("Ctrl+C interrompt l'action de l'onglet AFFICHÉ, pas celle d'un autre", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake un" + ENTER);
    const first = await launched(runs);
    input.type(ALT_1);
    expect(terminal.activeView).to.equal("server");
    input.type("/fake deux" + ENTER);
    const second = await launched(runs, 1);
    input.type(CTRL_C);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✗ \d+ deux/));
    expect(second.signal.aborted).to.equal(true);
    expect(first.signal.aborted).to.equal(false);
    terminal.close();
  });

  it("↑ dans l'onglet d'une commande rappelle les saisies de l'invite — la sienne comprise", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal, verbs } = prompted(
      false,
      COLS,
      ROWS,
      false,
      [action],
    );
    input.type("/clear" + ENTER);
    await vi.waitFor(() => expect(verbs.clear).toHaveBeenCalledTimes(1), WAIT);
    input.type("/fake build" + ENTER);
    (await launched(runs)).done(0);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✓ \d+ build/));
    input.type(UP);
    await rendered(written, (l) => expect(l.at(-1)).to.equal("❯ /fake build"));
    input.type(UP);
    await rendered(written, (l) => expect(l.at(-1)).to.equal("❯ /clear"));
    terminal.close();
  });

  it("relancée, l'action reprend SON onglet fini — depuis lui comme depuis serveur ; la sortie d'avant reste au-dessus", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake build" + ENTER);
    const first = await launched(runs);
    first.io.write("passe un\n");
    first.done(1);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✗ \d+ build/));
    input.type("/fake build" + ENTER);
    const second = await launched(runs, 1);
    // L'issue précédente est effacée tant que la relance tourne.
    let lines = await rendered(written, (l) => {
      expect(l.filter((x) => x === "❯ /fake build")).to.have.length(2);
      expect(tabs(l)).to.contain("build");
      expect(tabs(l)).to.not.contain("✗");
    });
    expect(tabs(lines)).to.not.contain("build 2");
    expect(runs).to.have.length(2);
    second.done(0);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✓ \d+ build/));
    input.type(ALT_1);
    expect(terminal.activeView).to.equal("server");
    input.type("/fake build" + ENTER);
    await launched(runs, 2);
    lines = await rendered(written, (l) =>
      expect(l.filter((x) => x === "❯ /fake build")).to.have.length(3),
    );
    expect(runs).to.have.length(3);
    expect(tabs(lines)).to.not.contain("build 2");
    expect(lines).to.contain("passe un");
    terminal.close();
  });

  it("relancée pendant qu'elle tourne encore, depuis serveur : un onglet neuf, suffixé", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake build" + ENTER);
    await launched(runs);
    input.type(ALT_1);
    expect(terminal.activeView).to.equal("server");
    input.type("/fake build" + ENTER);
    await launched(runs, 1);
    await rendered(written, (l) => expect(tabs(l)).to.contain("build 2"));
    expect(runs).to.have.length(2);
    terminal.close();
  });

  it("dans l'onglet fini d'une AUTRE commande, la saisie ouvre un onglet neuf — jamais sous le mauvais titre", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake build" + ENTER);
    (await launched(runs)).done(0);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✓ \d+ build/));
    input.type("/fake test" + ENTER);
    await launched(runs, 1);
    const lines = await rendered(written, (l) => {
      expect(tabs(l)).to.match(/\[\d+ test\]/);
      expect(l).to.contain("❯ /fake test");
    });
    expect(tabs(lines)).to.match(/✓ \d+ build/);
    // L'onglet affiché est le neuf : la saisie de « build » n'y est pas.
    expect(lines).to.not.contain("❯ /fake build");
    terminal.close();
  });

  it("fini : la barre dit qu'Échap ferme l'onglet ; Échap sur l'invite vide le ferme et rend serveur", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    input.type("/fake inspect" + ENTER);
    const run = await launched(runs);
    // Tant qu'elle tourne, Échap ne ferme rien.
    input.type("\x1b");
    await pastEscape();
    expect(terminal.activeView).to.equal("run:1");
    expect(
      tabs(
        await rendered(written, (l) => expect(tabs(l)).to.contain("1 serveur")),
      ),
    ).to.contain("inspect");
    run.done(1);
    await rendered(written, (l) =>
      expect(l.join("\n")).to.contain("Échap ferme cet onglet"),
    );
    // Une saisie en cours n'est pas effacée : la barre dit le geste.
    input.type("x");
    input.type("\x1b");
    const kept = await rendered(written, (l) =>
      expect(l.join("\n")).to.contain("saisie en cours — Ctrl+C l'efface"),
    );
    expect(tabs(kept)).to.contain("inspect");
    expect(kept).to.contain("❯ x");
    input.type("\x15");
    input.type("\x1b");
    await rendered(written, (l) => {
      expect(l.some((x) => x.includes("inspect"))).to.equal(false);
    });
    terminal.close();
  });

  it("souris captée : revenir par un clic sur l'onglet d'une commande finie le montre, sans le fermer", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(true, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake inspect" + ENTER);
    (await launched(runs)).done(0);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✓ \d+ inspect/));
    // Depuis l'onglet fini, une AUTRE commande ouvre son propre onglet.
    input.type("/fake build" + ENTER);
    (await launched(runs, 1)).done(0);
    const lines = await rendered(written, (l) =>
      expect(tabs(l)).to.match(/✓ \d+ build/),
    );
    expect(terminal.activeView).to.not.equal("run:1");
    const row = lines.findIndex((l) => l.includes("1 serveur"));
    expect(row, lines.join("\n")).to.be.greaterThan(-1);
    const column = (lines[row] ?? "").indexOf("inspect") + 1;
    // Appui et relâche en deux paquets, comme un vrai terminal.
    input.type(`\x1b[<0;${column};${row + 1}M`);
    await pastEscape();
    input.type(`\x1b[<0;${column};${row + 1}m`);
    // Au-delà du délai d'Échap : un reste de séquence ne doit rien fermer.
    await pastEscape();
    expect(terminal.activeView).to.equal("run:1");
    await rendered(written, (l) => expect(tabs(l)).to.contain("inspect"));
    terminal.close();
  });

  it("Échap sur le 4ᵉ onglet fini, clic sur le 3ᵉ avant l'expiration du délai d'Échap : le 4ᵉ se ferme, le 3ᵉ s'ouvre et RESTE", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(true, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake a" + ENTER);
    (await launched(runs)).done(0);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✓ \d+ a/));
    input.type("/fake b" + ENTER);
    (await launched(runs, 1)).done(0);
    const lines = await rendered(written, (l) =>
      expect(tabs(l)).to.match(/✓ \d+ b/),
    );
    expect(terminal.activeView).to.equal("run:2");
    const row = lines.findIndex((l) => l.includes("1 serveur"));
    expect(row, lines.join("\n")).to.be.greaterThan(-1);
    const column = (lines[row] ?? "").indexOf(" a") + 2;
    // Le délai d'Échap n'a pas expiré (boucle occupée) : le clic arrive
    // collé à lui, dans le même paquet.
    input.type(
      `\x1b\x1b[<0;${column};${row + 1}M\x1b[<0;${column};${row + 1}m`,
    );
    await pastEscape();
    expect(terminal.activeView).to.equal("run:1");
    const after = tabs(
      await rendered(written, (l) => {
        expect(tabs(l)).to.contain(" a");
        expect(tabs(l)).to.not.contain(" b");
      }),
    );
    expect(after).to.contain(" a");
    terminal.close();
  });

  it("une commande lente se voit travailler : tourniquet dans son onglet, durée sur la dernière ligne ; rien pour une commande rapide", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { action, runs } = launcher();
      const { written, input, terminal } = prompted(false, 100, ROWS, false, [
        action,
      ]);
      terminal.setStatus(
        null,
        { project: "mon-app", readyAt: "16:48", reloads: 0 },
        "ready",
      );
      input.type("/fake lent" + ENTER);
      const run = await launched(runs);
      // Sous le délai d'apparition : l'onglet et la règle restent fixes.
      let lines = await rendered(
        written,
        (l) => expect(tabs(l)).to.contain("lent"),
        100,
      );
      expect(tabs(lines)).to.not.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/u);
      vi.setSystemTime(Date.now() + 1500);
      await rendered(
        written,
        (l) => {
          expect(tabs(l)).to.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] \d+ lent/u);
          // La durée court depuis le lancement : au moins 1,5 s, jamais un
          // chiffre exact qu'un runner lent dépasse.
          const shown =
            /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] commande en cours · Ctrl\+C l'interrompt · l'onglet reste ouvert après · (\d+),(\d) s/u.exec(
              l.join("\n"),
            );
          expect(shown, l.join("\n")).to.not.equal(null);
          expect(Number(`${shown?.[1]}.${shown?.[2]}`)).to.be.at.least(1.5);
        },
        100,
      );
      run.done(0);
      lines = await rendered(
        written,
        (l) => expect(tabs(l)).to.match(/✓ \d+ lent/),
        100,
      );
      expect(lines.join("\n")).to.not.contain("commande en cours");
      terminal.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("la dernière ligne dit la règle de fermeture : en cours, puis fini — même en revenant sur l'onglet", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, 100, ROWS, false, [
      action,
    ]);
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    input.type("/fake inspect" + ENTER);
    const run = await launched(runs);
    await rendered(
      written,
      (l) =>
        expect(l.join("\n")).to.contain(
          "commande en cours · Ctrl+C l'interrompt",
        ),
      100,
    );
    // Fini HORS de vue : aucun message passager — c'est la ligne durable
    // qui le dit au retour. Témoin de la fin : le ✗ de l'onglet.
    input.type(ALT_1);
    expect(terminal.activeView).to.equal("server");
    run.done(1);
    const away = await rendered(
      written,
      (l) => expect(tabs(l)).to.match(/✗ \d+ inspect/),
      100,
    );
    expect(away.join("\n")).to.not.contain("ferme cet onglet");
    input.type(ALT_2);
    const back = (
      await rendered(
        written,
        (l) =>
          expect(l.join("\n")).to.contain(
            "échec · Échap ou /close ferme cet onglet",
          ),
        100,
      )
    ).join("\n");
    expect(back).to.not.contain("le prochain lancement ferme");
    terminal.close();
  });

  it("au plafond, la dernière ligne prévient que le prochain lancement ferme le plus ancien fini", async () => {
    // Le message passager de fin (3 s) passe d'abord ; la règle durable lui succède.
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, 160, ROWS, false, [
      action,
    ]);
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    for (const [i, name] of ["a", "b", "c", "d"].entries()) {
      input.type(`/fake ${name}` + ENTER);
      (await launched(runs, i)).done(0);
      await rendered(
        written,
        (l) => expect(tabs(l)).to.match(new RegExp(`✓ \\d+ ${name}\\b`)),
        160,
      );
    }
    await rendered(
      written,
      (l) =>
        expect(l.join("\n")).to.contain(
          "4 ouverts : le prochain lancement ferme le plus ancien fini",
        ),
      160,
    );
    terminal.close();
  });

  it("/close ferme l'onglet d'une commande finie ; sur serveur, il refuse en le disant", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    input.type("/close" + ENTER);
    await rendered(written, (l) =>
      expect(l.join("\n")).to.contain("cet onglet ne se ferme pas"),
    );
    input.type("/fake build" + ENTER);
    (await launched(runs)).done(0);
    await rendered(written, (l) => expect(tabs(l)).to.match(/✓ \d+ build/));
    input.type("/close" + ENTER);
    await rendered(written, (l) => {
      expect(l.some((x) => x.includes("build"))).to.equal(false);
    });
    terminal.close();
  });

  it("au plafond : un 5ᵉ lancement est refusé ; tous finis, le plus ancien onglet se referme", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, 200, ROWS, false, [
      action,
    ]);
    // La barre d’état porte les messages passagers.
    terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    for (const [i, name] of ["aa", "bb", "cc", "dd"].entries()) {
      input.type(ALT_1);
      expect(terminal.activeView).to.equal("server");
      input.type(`/fake ${name}` + ENTER);
      await launched(runs, i);
    }
    input.type(ALT_1);
    input.type("/fake ee" + ENTER);
    await rendered(
      written,
      (l) => expect(l.join("\n")).to.contain("4 commandes tournent déjà"),
      200,
    );
    expect(runs).to.have.length(4);
    for (const run of runs) run.done(0);
    await rendered(
      written,
      (l) => expect(tabs(l).match(/✓/g)).to.have.length(4),
      200,
    );
    input.type("\x15");
    input.type(ALT_1);
    expect(terminal.activeView).to.equal("server");
    input.type("/fake ee" + ENTER);
    await launched(runs, 4);
    const line = tabs(
      await rendered(
        written,
        (l) => {
          expect(tabs(l)).to.contain("ee");
          expect(tabs(l)).to.not.contain("aa");
        },
        200,
      ),
    );
    expect(line).to.contain("bb");
    expect(runs).to.have.length(5);
    terminal.close();
  });
});

describe("plein écran — une question posée depuis l'invite (#538, lot 2b-2)", () => {
  const ALT_1 = "\x1b1";
  const settle = (): Promise<void> => nextFrame();
  const tabs = (lines: readonly string[]): string =>
    lines.find((l) => l.includes("1 serveur")) ?? "";

  it("la question prend la place de la saisie ; Entrée répond, la ligne réglée reste au journal — le secret jamais", async () => {
    const { action, runs } = launcher();
    const { root, written, input, terminal } = prompted(
      false,
      COLS,
      ROWS,
      false,
      [action],
    );
    input.type("/fake add" + ENTER);
    await settle();
    const run = runs[0];
    if (run === undefined) throw new Error("rien de lancé");
    const name = run.io.ask(
      { kind: "input", key: "name", message: "Nom du compte", required: true },
      run.signal,
    );
    await settle();
    let lines = await screen(written);
    expect(lines.at(-1)?.trimEnd()).to.equal("? Nom du compte");
    // Une réponse vide est refusée sur place, par le moteur.
    input.type(ENTER);
    await settle();
    expect((await screen(written)).join("\n")).to.contain(
      "une réponse est requise",
    );
    input.type("alice" + ENTER);
    expect(await name).to.deep.equal({ action: "accept", value: "alice" });
    await settle();
    lines = await screen(written);
    expect(lines).to.contain("✔ Nom du compte alice");
    expect(lines.at(-1)?.trimEnd()).to.equal("❯");
    const secret = run.io.ask(
      { kind: "secret", key: "password", message: "Mot de passe" },
      run.signal,
    );
    await settle();
    input.type("s3cret!");
    await settle();
    expect((await screen(written)).at(-1)?.trimEnd()).to.equal(
      "? Mot de passe •••••••",
    );
    input.type(ENTER);
    expect(await secret).to.deep.equal({ action: "accept", value: "s3cret!" });
    await settle();
    expect(await screen(written)).to.contain("✔ Mot de passe (saisi)");
    // Ni l'écran, ni l'historique de l'invite n'ont vu le secret.
    expect(written.join("")).to.not.contain("s3cret!");
    const saved = path.join(root, PROMPT_HISTORY_FILE);
    if (fs.existsSync(saved)) {
      expect(fs.readFileSync(saved, "utf8")).to.not.contain("s3cret!");
    }
    terminal.close();
  });

  it("l'onglet quitté garde sa question et porte un ? ; revenu, Ctrl+C l'annule", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake add" + ENTER);
    await settle();
    const run = runs[0];
    if (run === undefined) throw new Error("rien de lancé");
    const outcome = run.io.ask(
      { kind: "confirm", key: "go", message: "Créer le compte ?" },
      run.signal,
    );
    input.type(ALT_1);
    await settle();
    let lines = await screen(written);
    expect(tabs(lines)).to.match(/\? \d+ add/);
    expect(lines.at(-1)?.trimEnd()).to.equal("❯");
    input.type(ALT_2);
    await settle();
    lines = await screen(written);
    expect(lines.at(-1)?.trimEnd()).to.equal("? Créer le compte ? (o/N)");
    input.type(CTRL_C);
    expect(await outcome).to.deep.equal({ action: "cancel" });
    await settle();
    lines = await screen(written);
    expect(lines).to.contain("✗ Créer le compte ? (annulé)");
    expect(tabs(lines)).to.not.match(/\? \d+ add/);
    // Le Ctrl+C a annulé la question, pas la commande : elle décide seule.
    expect(run.signal.aborted).to.equal(false);
    terminal.close();
  });

  it("commande finie ou interrompue : sa question est retirée, la saisie revient", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, COLS, ROWS, false, [
      action,
    ]);
    input.type("/fake add" + ENTER);
    await settle();
    const run = runs[0];
    if (run === undefined) throw new Error("rien de lancé");
    const gone = new AbortController();
    const outcome = run.io.ask(
      { kind: "input", key: "name", message: "Nom du compte" },
      gone.signal,
    );
    await settle();
    expect((await screen(written)).at(-1)?.trimEnd()).to.equal(
      "? Nom du compte",
    );
    gone.abort();
    expect(await outcome).to.deep.equal({ action: "cancel" });
    await settle();
    expect((await screen(written)).at(-1)?.trimEnd()).to.equal("❯");
    terminal.close();
  });

  it("une action de l'invite confirme par le même moteur (D8) : o accepte, n décline", async () => {
    const { action, runs } = launcher();
    const { input, terminal } = prompted(false, COLS, ROWS, false, [action]);
    input.type("/fake rm" + ENTER);
    await settle();
    const run = runs[0];
    if (run === undefined) throw new Error("rien de lancé");
    const yes = run.io.confirm({ title: "Supprimer ?", risk: "destructive" });
    await settle();
    input.type("o");
    expect((await yes).action).to.equal("accept");
    const no = run.io.confirm({ title: "Encore ?", risk: "write" });
    await settle();
    input.type("n");
    const decision = await no;
    expect(decision.action).to.equal("decline");
    expect(decision.id).to.not.equal((await yes).id);
    terminal.close();
  });
});

describe("plein écran — la fin d'une commande se lit au bas de sa sortie (#538, lot 2b-2)", () => {
  const ALT_1 = "\x1b1";
  const settle = (): Promise<void> => nextFrame();

  it("finie, l'action laisse dans SON onglet une ligne de fin : issue, durée, geste — sur une ligne à elle", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, 100, ROWS, false, [
      action,
    ]);
    input.type("/fake build" + ENTER);
    await settle();
    // Une sortie qui ne finit pas sa ligne : la ligne de fin n'y est pas collée.
    runs[0]?.io.write("compilé");
    runs[0]?.done(0);
    await settle();
    let lines = (await screen(written, 100)).map((l) => l.trimEnd());
    const at = lines.indexOf("compilé");
    expect(at, lines.join("\n")).to.be.greaterThan(-1);
    expect(lines[at + 1]).to.match(
      /^── ✓ terminée · \d+ ms · Échap ferme cet onglet$/u,
    );
    // Relancée dans son onglet (D9) : la ligne sépare aussi les passes.
    input.type("/fake build" + ENTER);
    await settle();
    runs[1]?.done(2);
    await settle();
    lines = (await screen(written, 100)).map((l) => l.trimEnd());
    expect(lines.filter((l) => l.startsWith("── ✓ terminée"))).to.have.length(
      1,
    );
    expect(lines.some((l) => l.startsWith("── ✗ échec (code 2) · "))).to.equal(
      true,
    );
    terminal.close();
  });

  it("l'onglet d'une commande montre sa ligne EN COURS — un `Password:` sur la sortie d'erreur, puis un tourniquet", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, 100, ROWS, false, [
      action,
    ]);
    input.type("/fake login" + ENTER);
    await settle();
    // Sans fin de ligne : un terminal la montre, l'onglet aussi.
    runs[0]?.io.write("Mot de passe : ", "err");
    await settle();
    let lines = (await screen(written, 100)).map((l) => l.trimEnd());
    expect(lines, lines.join("\n")).to.include("Mot de passe :");
    // Le tourniquet écrit ensuite : seule sa dernière image se voit.
    runs[0]?.io.write("\r⠋ chargement", "out");
    runs[0]?.io.write("\r⠙ chargement", "out");
    await settle();
    lines = (await screen(written, 100)).map((l) => l.trimEnd());
    expect(lines, lines.join("\n")).to.include("⠙ chargement");
    // L’image écrasée, sur SA ligne : l’onglet a son propre tourniquet
    // (`BRAILLE_FRAMES`, passé 150 ms), dont l’image suit l’horloge.
    expect(lines.some((l) => l.includes("⠋ chargement"))).to.equal(false);
    expect(lines).to.not.include("Mot de passe :");
    // Interrompue sans fin de ligne : le reste entre au journal, AU-DESSUS de
    // la ligne de fin, et rien ne reste « en cours » sous elle.
    runs[0]?.io.write("\r\x1b[2K", "out");
    runs[0]?.done(130);
    await settle();
    lines = (await screen(written, 100)).map((l) => l.trimEnd());
    const at = lines.indexOf("Mot de passe :");
    expect(at, lines.join("\n")).to.be.greaterThan(-1);
    expect(lines[at + 1]).to.match(/^── ✗ interrompue · /u);
    expect(lines.some((l) => l.includes("chargement"))).to.equal(false);
    terminal.close();
  });

  /** Un lanceur de commande du CLI qui ne finit que quand le test le dit. */
  const heldLauncher = () => {
    const launched: string[][] = [];
    const finish: ((code: number) => void)[] = [];
    const launch = vi.fn(
      (argv: readonly string[]) =>
        new Promise<number>((resolve) => {
          launched.push([...argv]);
          finish.push(resolve);
        }),
    );
    return { launched, finish, launch };
  };

  it("une commande lancée pendant le build ATTEND sa fin dans son onglet ouvert, puis part", async () => {
    const { launched, finish, launch } = heldLauncher();
    const { written, input, terminal } = prompted(false, 100, ROWS, false, [
      cliCommandAction(() => MANIFEST, launch),
    ]);
    terminal.setPhase("building");
    input.type("/nodefony build --force" + ENTER);
    await settle();
    let lines = (await screen(written, 100)).map((l) => l.trimEnd());
    expect(lines, lines.join("\n")).to.include("attend la fin du build…");
    expect(launch).not.toHaveBeenCalled();
    // Le build réussit, le serveur recharge : la commande part sans attendre
    // qu'il soit prêt — un rechargement qui plante (migration manquante)
    // bloquerait sinon la commande même qui le répare.
    terminal.setPhase("restarting");
    await settle();
    expect(launched).to.deep.equal([["build", "--force"]]);
    finish[0]?.(0);
    await settle();
    lines = (await screen(written, 100)).map((l) => l.trimEnd());
    expect(
      lines.some((l) => l.startsWith("── ✓ terminée · ")),
      lines.join("\n"),
    ).to.equal(true);
    terminal.close();
  });

  it("build en échec : la commande en attente ne part pas, et son onglet dit « non lancée »", async () => {
    const { launch } = heldLauncher();
    const { written, input, terminal } = prompted(false, 100, ROWS, false, [
      cliCommandAction(() => MANIFEST, launch),
    ]);
    terminal.setPhase("ready");
    terminal.setPhase("building");
    input.type("/nodefony inspect" + ENTER);
    await settle();
    // Le superviseur garde l'ancien serveur : la barre revient à « prêt ».
    terminal.setPhase("ready", { buildFailed: true });
    await settle();
    const lines = (await screen(written, 100)).map((l) => l.trimEnd());
    expect(lines, lines.join("\n")).to.include(
      "build en échec — la commande n'est pas lancée",
    );
    expect(lines.some((l) => l.startsWith("── ✗ non lancée · "))).to.equal(
      true,
    );
    expect(launch).not.toHaveBeenCalled();
    terminal.close();
  });

  it("Ctrl+C pendant l'attente : interrompue, et le build fini ne la relance pas", async () => {
    const { launch } = heldLauncher();
    const { written, input, terminal } = prompted(false, 100, ROWS, false, [
      cliCommandAction(() => MANIFEST, launch),
    ]);
    terminal.setPhase("building");
    input.type("/nodefony build" + ENTER);
    await settle();
    input.type(CTRL_C);
    await settle();
    const lines = (await screen(written, 100)).map((l) => l.trimEnd());
    expect(
      lines.some((l) => l.startsWith("── ✗ interrompue · ")),
      lines.join("\n"),
    ).to.equal(true);
    terminal.setPhase("restarting");
    await settle();
    expect(launch).not.toHaveBeenCalled();
    terminal.close();
  });

  it("interrompue : « interrompue », pas un échec chiffré ; un onglet sans lancement n'en reçoit aucune", async () => {
    const { action, runs } = launcher();
    const { written, input, terminal } = prompted(false, 100, ROWS, false, [
      action,
    ]);
    input.type("/fake lent" + ENTER);
    await settle();
    input.type(CTRL_C);
    await settle();
    expect(runs[0]?.signal.aborted).to.equal(true);
    const lines = (await screen(written, 100)).map((l) => l.trimEnd());
    expect(lines.some((l) => l.startsWith("── ✗ interrompue · "))).to.equal(
      true,
    );
    // Un verbe du superviseur, dans l'onglet serveur : aucune ligne de fin.
    input.type(ALT_1);
    await settle();
    input.type("/status" + ENTER);
    await settle();
    expect(
      (await screen(written, 100)).some((l) => l.startsWith("── ")),
    ).to.equal(false);
    terminal.close();
  });
});

describe("plein écran — `/term`, le terminal prêté (#538)", () => {
  const LEAVE = "\x1b[?1049l";
  const ENTER_ALT = "\x1b[?1049h";
  const count = (written: readonly string[], needle: string): number =>
    written.join("").split(needle).length - 1;
  /** Un programme interactif piloté à la main : il finit quand on le dit. */
  function program() {
    let finish: (code: number) => void = () => {};
    let signal: AbortSignal | null = null;
    const launch = vi.fn((_line: string, _io: IPromptIO, s: AbortSignal) => {
      signal = s;
      return new Promise<number>((resolve) => {
        finish = resolve;
      });
    });
    return {
      action: terminalLineAction(launch),
      launch,
      finish: (code: number) => finish(code),
      signal: () => signal,
    };
  }

  it("prête le terminal : plein écran quitté, mode cuit, clavier rendu, plus aucune image", async () => {
    const prog = program();
    const { input, terminal, written } = prompted(false, COLS, ROWS, false, [
      prog.action,
    ]);
    await nextFrame();
    input.type("/term vim" + ENTER);
    await nextFrame();
    expect(prog.launch).toHaveBeenCalledTimes(1);
    expect(prog.launch.mock.calls[0]?.[0]).to.equal("vim");
    expect(terminal.lent).to.equal(true);
    expect(count(written, LEAVE)).to.equal(1);
    expect(input.raw).to.equal(false);
    expect(input.listenerCount("data")).to.equal(0);
    // Le serveur parle pendant le prêt : le modèle avance, rien n'est dessiné.
    const before = written.length;
    terminal.ingest("server", "out", "pendant le prêt\n");
    await nextFrame();
    expect(written.length).to.equal(before);
    prog.finish(0);
    terminal.close();
  });

  it("fini, il demande une touche ; la touche ramène l'écran sans aller à l'invite, et l'issue s'écrit dans l'onglet", async () => {
    const prog = program();
    const { input, terminal, written } = prompted(false, COLS, ROWS, false, [
      prog.action,
    ]);
    await nextFrame();
    input.type("/term npm init" + ENTER);
    await nextFrame();
    terminal.ingest("server", "out", "écrit pendant le prêt\n");
    prog.finish(0);
    await nextFrame();
    expect(written.join("")).to.include("une touche pour revenir à nodefony");
    expect(terminal.lent, "la touche n'est pas encore frappée").to.equal(true);
    expect(input.raw, "la touche se lit en mode brut").to.equal(true);
    expect(count(written, ENTER_ALT)).to.equal(1);
    input.type("x");
    await nextFrame();
    await nextFrame();
    expect(terminal.lent).to.equal(false);
    expect(count(written, ENTER_ALT)).to.equal(2);
    expect(input.raw).to.equal(true);
    expect(input.listenerCount("data")).to.equal(1);
    const shown = await screen(written);
    expect(shown.some((l) => l.includes("écrit pendant le prêt"))).to.equal(
      true,
    );
    expect(shown.some((l) => /── ✓ terminée · /u.test(l))).to.equal(true);
    expect(shown.some((l) => l.includes("Échap ferme"))).to.equal(false);
    // La touche du retour n'a rien écrit dans l'invite.
    expect(shown.at(-1)?.includes("❯ x")).to.equal(false);
    terminal.close();
  });

  // #1007 — l'écran d'avant garde ce qu'on y écrit. Restée, la ligne de la
  // touche reparaissait au prêt suivant, programme en marche : la touche
  // partait au programme, et l'on croyait Nodefony figé.
  it("l'écran d'avant : un en-tête nomme le programme, la ligne de la touche s'efface au retour (#1007)", async () => {
    const prog = program();
    const { input, terminal, written } = prompted(false, COLS, ROWS, false, [
      prog.action,
    ]);
    /** L'écran d'avant (tampon normal), tel qu'un terminal le rend. */
    const before = async (): Promise<string[]> => {
      const term = new xterm.Terminal({
        cols: COLS,
        rows: ROWS,
        allowProposedApi: true,
      });
      await new Promise<void>((resolve) =>
        term.write(written.join(""), resolve),
      );
      const buf = term.buffer.normal;
      const lines: string[] = [];
      for (let i = 0; i < buf.length; i++) {
        lines.push(buf.getLine(i)?.translateToString(true) ?? "");
      }
      term.dispose();
      return lines;
    };
    await nextFrame();
    input.type("/term npm init" + ENTER);
    await nextFrame();
    expect(
      (await before()).some((l) =>
        l.includes(
          "── /term npm init · retour à nodefony à la fin du programme",
        ),
      ),
      "l'en-tête nomme la ligne prêtée",
    ).to.equal(true);
    prog.finish(0);
    await nextFrame();
    input.type("x");
    await nextFrame();
    await nextFrame();
    expect(terminal.lent).to.equal(false);
    // Le prêt suivant, programme en marche : l'écran d'avant ne dit pas
    // d'appuyer sur une touche — et l'en-tête masque un secret de la ligne.
    input.type("/term psql postgres://alice:s3cr3t@db/app" + ENTER);
    await nextFrame();
    expect(terminal.lent).to.equal(true);
    const shown = await before();
    expect(
      shown.some((l) => l.includes("une touche pour revenir")),
      shown.filter(Boolean).join("\n"),
    ).to.equal(false);
    expect(shown.some((l) => l.includes("── /term psql"))).to.equal(true);
    expect(shown.join("\n")).to.not.include("s3cr3t");
    prog.finish(0);
    terminal.close();
  });

  it("l'arrêt pendant le prêt interrompt le programme, sans attendre de touche ni quitter deux fois le plein écran", async () => {
    const prog = program();
    const { input, terminal, written } = prompted(false, COLS, ROWS, false, [
      prog.action,
    ]);
    await nextFrame();
    input.type("/term vim" + ENTER);
    await nextFrame();
    terminal.close();
    expect(prog.signal()?.aborted).to.equal(true);
    expect(terminal.lent).to.equal(false);
    prog.finish(130);
    await nextFrame();
    expect(count(written, LEAVE)).to.equal(1);
    expect(written.join("")).to.not.include("une touche pour revenir");
    expect(input.listenerCount("data")).to.equal(0);
  });

  it("l'arrêt interrompt aussi une commande de l'invite en cours — sinon, chef de son groupe, elle survivrait", async () => {
    const seen: { signal: AbortSignal | null } = { signal: null };
    const long: IPromptAction = {
      id: "long",
      matches: (input) => input === "/long",
      run: (_input, _io, s) => {
        seen.signal = s;
        return new Promise<number>(() => {});
      },
    };
    const { input, terminal } = prompted(false, COLS, ROWS, false, [long]);
    input.type("/long" + ENTER);
    await nextFrame();
    expect(seen.signal).to.not.equal(null);
    terminal.leaveFullscreen();
    expect(seen.signal?.aborted).to.equal(true);
    terminal.close();
  });
});

describe("plein écran — le filtre du journal, & et Ctrl+F (#1059)", () => {
  const CTRL_F = "\x06";
  const ESCAPE = "\x1b";
  const JOURNAL = [
    "INFO    MODULE studio      : studio UI delivery: vite",
    "DEBUG   reverse-proxy      : mount /_vite/default/ (module)",
    "DEBUG   MODULE test        : route + [GET] /nodefony/test/fw/error/sync",
    "INFO    frontend           : vite [vue] ready on 127.0.0.1:5181",
    "ERROR   MODULE demo        : demo.ts a planté",
  ];
  // La barre d'état porte ses messages en 120×30, le décor réel.
  const W = 120;
  const H = 30;
  /** Une invite au décor du Deck : barre d'état posée, journal réel. */
  function deck() {
    const set = prompted(false, W, H);
    set.terminal.setStatus(
      null,
      { project: "mon-app", readyAt: "16:48", reloads: 0 },
      "ready",
    );
    for (const line of JOURNAL)
      set.terminal.ingest("server", "out", `${line}\n`);
    return set;
  }
  const shows = (lines: readonly string[], text: string): boolean =>
    lines.some((l) => l.includes(text));

  it("&vite -mount ne montre que les lignes retenues, sans écho ; & seul rend tout", async () => {
    const { written, input, terminal } = deck();
    input.type("&vite -mount" + ENTER);
    await nextFrame();
    let lines = await screen(written, W, H);
    expect(shows(lines, "studio UI delivery: vite")).to.equal(true);
    expect(shows(lines, "vite [vue] ready")).to.equal(true);
    expect(shows(lines, "mount /_vite/default/")).to.equal(false);
    expect(shows(lines, "route + [GET]")).to.equal(false);
    // Le filtre ne s'écrit pas dans le journal qu'il filtre.
    expect(shows(lines, "❯ &vite")).to.equal(false);
    expect(shows(lines, "filtre « vite -mount » : 2/5 lignes")).to.equal(true);
    input.type("&" + ENTER);
    await nextFrame();
    lines = await screen(written, W, H);
    expect(shows(lines, "mount /_vite/default/")).to.equal(true);
    expect(shows(lines, "route + [GET]")).to.equal(true);
    expect(shows(lines, "filtre «")).to.equal(false);
    terminal.close();
  });

  it("casse intelligente : &ERROR garde le niveau, laisse la route /error", async () => {
    const { written, input, terminal } = deck();
    input.type("&ERROR" + ENTER);
    await nextFrame();
    const lines = await screen(written, W, H);
    expect(shows(lines, "demo.ts a planté")).to.equal(true);
    expect(shows(lines, "/fw/error/sync")).to.equal(false);
    terminal.close();
  });

  it("une ligne arrivée après coup passe le filtre en direct", async () => {
    const { written, input, terminal } = deck();
    input.type("&vite" + ENTER);
    terminal.ingest(
      "server",
      "out",
      "vite [angular] ready on 127.0.0.1:5177\n",
    );
    terminal.ingest("server", "out", "rien à voir\n");
    await nextFrame();
    const lines = await screen(written, W, H);
    expect(shows(lines, "vite [angular] ready")).to.equal(true);
    expect(shows(lines, "rien à voir")).to.equal(false);
    terminal.close();
  });

  it("aucune ligne ne passe : la barre le dit", async () => {
    const { written, input, terminal } = deck();
    input.type("&introuvable" + ENTER);
    await nextFrame();
    expect(
      shows(
        await screen(written, W, H),
        "aucune ligne ne correspond à « introuvable »",
      ),
    ).to.equal(true);
    terminal.close();
  });

  it("une expression non fermée reste dans la saisie, l'erreur dite, rien filtré", async () => {
    const { written, input, terminal } = deck();
    input.type("&/ready" + ENTER);
    await nextFrame();
    const lines = await screen(written, W, H);
    expect(shows(lines, "expression non fermée")).to.equal(true);
    expect(lines.some((l) => l === "❯ &/ready")).to.equal(true);
    expect(shows(lines, "mount /_vite/default/")).to.equal(true);
    terminal.close();
  });

  it("↑ rappelle le filtre : il est gardé dans l'historique", async () => {
    const { written, input, terminal } = deck();
    input.type("&vite" + ENTER);
    input.type(UP);
    await nextFrame();
    expect((await screen(written, W, H)).some((l) => l === "❯ &vite")).to.equal(
      true,
    );
    terminal.close();
  });

  it("le titre de l'onglet porte le filtre", async () => {
    const { written, input, terminal } = deck();
    terminal.addView({ id: "run:1", title: "run", channels: "run:1" });
    input.type("&vite" + ENTER);
    await nextFrame();
    expect(shows(await screen(written, W, H), "serveur ⧩ vite")).to.equal(true);
    terminal.close();
  });

  it("Ctrl+F sur une invite vide filtre à la frappe ; Échap rend le journal entier", async () => {
    const { written, input, terminal } = deck();
    input.type(CTRL_F);
    expect(terminal.band).to.not.equal(null);
    input.type("ready");
    await nextFrame();
    let lines = await screen(written, W, H);
    expect(shows(lines, "vite [vue] ready")).to.equal(true);
    expect(shows(lines, "mount /_vite/default/")).to.equal(false);
    expect(shows(lines, "& ready")).to.equal(true);
    input.type(ESCAPE);
    // Échap seul : attendre la bande RETIRÉE, pas une durée.
    await vi.waitFor(() => expect(terminal.band).to.equal(null));
    await nextFrame();
    lines = await screen(written, W, H);
    expect(shows(lines, "mount /_vite/default/")).to.equal(true);
    terminal.close();
  });

  it("Ctrl+F puis Entrée garde le filtre", async () => {
    const { written, input, terminal } = deck();
    input.type(CTRL_F + "ready" + ENTER);
    await nextFrame();
    expect(terminal.band).to.equal(null);
    const lines = await screen(written, W, H);
    expect(shows(lines, "mount /_vite/default/")).to.equal(false);
    expect(shows(lines, "filtre « ready » : 1/5 lignes")).to.equal(true);
    terminal.close();
  });

  it("Ctrl+F dans une saisie avance le curseur, comme avant (D3)", async () => {
    const { written, input, terminal } = deck();
    // Ctrl+A au début, Ctrl+F avance d'un caractère, puis on insère.
    input.type("ab\x01" + CTRL_F + "X");
    await nextFrame();
    expect(terminal.band).to.equal(null);
    expect((await screen(written, W, H)).some((l) => l === "❯ aXb")).to.equal(
      true,
    );
    terminal.close();
  });
});
