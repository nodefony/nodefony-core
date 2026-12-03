/**
 * Les builds du superviseur (`DevBuilder`) : verdicts du build de démarrage,
 * rappel après le boot, rebuild ciblé d'un cycle, indicateur d'étape, et
 * arrêt de l'ARBRE d'un build en cours. Lancements RÉELS : un faux `rolldown`,
 * résolu dans le `node_modules` d'une application jetable, tient le rôle du
 * binaire — il note où et avec quoi il est lancé, réussit, échoue ou pend.
 */
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { DevBuilder, type IBuildTerminal } from "../service/dev/DevBuilder";
import { APP_DEV_BUILD_ARGS } from "../service/dev/devBuildPlan";
import { signalChildTree } from "../service/dev/devProcess";
import { ERASE_LINE } from "../service/dev/statusLine";
import {
  type FakeBuildMode,
  installFakeBuildTools,
} from "./fixtures/fakeBuildTools";

const dirs: string[] = [];
/** Les builders du cas : c'est EUX qui tiennent la poignée de leur build. */
const builders: DevBuilder[] = [];
/** Les builds lancés par un cas, attendus avant de supprimer leur dossier. */
const runs: Promise<unknown>[] = [];
// Un cas tombé en route ne laisse aucun process : le build est arrêté par son
// PROPRIÉTAIRE (`killBuild`, qui tient la poignée), et son petit-enfant attendu
// mort AVANT la suppression — sous Windows, un dossier qu'un process a pour
// répertoire courant ne se supprime pas (axiome 7).
//
// Jamais un PID relu dans un fichier : le build y a écrit le sien, puis il est
// mort, et Windows redonne ce numéro presque aussitôt. Le signaler abattait un
// process ÉTRANGER — le process de travail vitest d'une autre suite, que turbo
// fait tourner en parallèle (#1067). Sonder ce PID reste permis : au pire on
// attend pour rien ; le petit-enfant, lui, se termine seul au bout de 30 s.
afterEach(async () => {
  await Promise.allSettled(builders.splice(0).map((b) => b.killBuild()));
  for (const d of dirs) {
    const pid = readPid(path.join(d, "grandchild"));
    if (pid !== null) await until(() => !alive(pid), 5_000).catch(() => {});
  }
  // Le build capturé réglé, ses flux sont fermés : sous Windows, un dossier
  // qu'un process tient encore ne se supprime pas (EPERM). Les réessais ne
  // sont qu'une ceinture.
  await Promise.allSettled(runs.splice(0));
  for (const d of dirs.splice(0)) {
    rmSync(d, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
});

type Mode = FakeBuildMode;

/**
 * Une application STANDALONE (sans `turbo.json`) et son faux `rolldown`.
 * Le mode se lit dans `mode` à chaque lancement ; `calls` reçoit une ligne
 * `<cwd>\t<args>` par lancement. En mode `hang`, il lance un petit-enfant
 * dont le pid part dans `grandchild`, puis attend qu'on le tue.
 */
function app(mode: Mode = "ok") {
  // Chemins RÉELS des deux côtés : `/private` sous macOS, noms courts sous Windows.
  const root = realpathSync.native(
    mkdtempSync(path.join(os.tmpdir(), "nf-dev-builder-")),
  );
  dirs.push(root);
  installFakeBuildTools(root);
  writeFileSync(path.join(root, "package.json"), '{"name":"app"}');
  writeFileSync(path.join(root, "mode"), mode);
  const calls = () =>
    existsSync(path.join(root, "calls"))
      ? readFileSync(path.join(root, "calls"), "utf8")
          .trim()
          .split("\n")
          .map((l) => l.split("\t"))
          .map(([cwd = "", args = ""]) => [realpathSync.native(cwd), args])
      : [];
  return { root, calls };
}

/** Le superviseur vu des builds : ce qu'ils écrivent, disent et signalent. */
function host(tty = false) {
  const out: string[] = [];
  const logs: [string, string][] = [];
  const activity: (string | null)[] = [];
  const phases: string[] = [];
  const state = { stopping: false };
  const terminal: IBuildTerminal = {
    setActivity: (step) => void activity.push(step),
    setPhase: (phase) => void phases.push(phase),
  };
  return {
    out,
    logs,
    activity,
    phases,
    state,
    stream: { isTTY: tty },
    host: {
      terminal: () => terminal,
      write: (text: string) => void out.push(text),
      log: (msg: string, color: string) => void logs.push([color, msg]),
      isStopping: () => state.stopping,
      signalGroup: (child: ChildProcess, signal: NodeJS.Signals) => {
        signalChildTree(child, signal);
      },
    },
  };
}

function builder(root: string, h: ReturnType<typeof host>): DevBuilder {
  const b = new DevBuilder(root, h.stream, h.host);
  builders.push(b);
  return b;
}

/** Un dist à jour : présent, avec ses maps, plus récent que toute source. */
function freshDist(dir: string): void {
  mkdirSync(path.join(dir, "dist"), { recursive: true });
  writeFileSync(path.join(dir, "dist", "index.js"), "");
  writeFileSync(path.join(dir, "dist", "index.js.map"), "{}");
}

/** Le pid écrit dans `file`, s'il est un entier strictement positif — sinon `null`. */
function readPid(file: string): number | null {
  if (!existsSync(file)) return null;
  const pid = Number(readFileSync(file, "utf8"));
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** Attend qu'un pid valide soit écrit dans `file`. */
async function waitPid(file: string): Promise<number> {
  let pid: number | null = null;
  await until(() => (pid = readPid(file)) !== null);
  if (pid === null) throw new Error(`aucun pid dans ${file}`);
  return pid;
}

/**
 * Attend le petit-enfant d'un faux build `hang` — ou le FAIT qui rend
 * l'attente vaine : le build a rendu la main avant de le lancer.
 *
 * Attendre le seul fichier `grandchild` faisait d'un build mort en route une
 * « attente dépassée » au bout de 10 s, sans rien de plus (#1045, vécu sous
 * Windows) : ni s'il avait démarré, ni s'il vivait encore. Un build tué de
 * l'extérieur — un PID réattribué, puis signalé par le nettoyage d'une autre
 * suite (#1067) — tombe désormais aussitôt, en le disant. Le délai ne sert plus
 * qu'à un build VIVANT et lent (une passe Windows : 0,5 s mesuré pour 10 s).
 *
 * @param root - la racine de l'application jetable.
 * @param run - le build en cours ; sa fin est le fait attendu en concurrence.
 * @returns le pid du petit-enfant, prêt (son écouteur est posé).
 */
async function waitGrandchild(
  root: string,
  run: Promise<unknown>,
): Promise<number> {
  let ended: string | null = null;
  run.then(
    (value) => void (ended = `rendu ${String(value)}`),
    (error: unknown) => void (ended = `rejeté : ${String(error)}`),
  );
  const file = path.join(root, "grandchild");
  let pid: number | null = null;
  try {
    await until(() => (pid = readPid(file)) !== null || ended !== null);
  } catch {
    throw new Error(
      `petit-enfant absent après 10 s, build toujours en cours — ${describeFakeBuild(root)}`,
    );
  }
  if (pid !== null) return pid;
  throw new Error(
    `le build a fini (${String(ended)}) AVANT de lancer son petit-enfant — ` +
      `tué de l'extérieur ? ${describeFakeBuild(root)}`,
  );
}

/** L'état du faux build, relevé dans son dossier : de quoi trancher un échec. */
function describeFakeBuild(root: string): string {
  const calls = existsSync(path.join(root, "calls"))
    ? "lancé"
    : "jamais lancé (`calls` absent)";
  const build = readPid(path.join(root, "buildpid"));
  // Sondé, jamais signalé : le numéro a pu être réattribué (#1067).
  const state =
    build === null
      ? "aucun `buildpid`"
      : `\`buildpid\` ${build} ${alive(build) ? "vivant" : "mort"}`;
  return `faux build ${calls}, ${state}`;
}

function alive(pid: number): boolean {
  // `kill(0)` ou un pid négatif viserait un GROUPE, jamais un process.
  if (pid <= 0) throw new Error(`pid non constaté : ${pid}`);
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(test: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error("attente dépassée");
    await delay(20);
  }
}

describe("DevBuilder — le build de démarrage (application autonome)", () => {
  it("dist à jour : rien n'est lancé, et c'est dit", async () => {
    const a = app();
    freshDist(a.root);
    const h = host();
    await builder(a.root, h).ensureBuilt();
    expect(a.calls()).to.deep.equal([]);
    expect(h.logs).to.deep.equal([
      ["green", "app déjà construite (dist à jour)"],
    ]);
  });

  it("premier build réussi : l'étape est annoncée, le verdict est vert, rien à rejouer", async () => {
    const a = app("ok");
    const h = host();
    const b = builder(a.root, h);
    await b.ensureBuilt();
    expect(a.calls()).to.deep.equal([[a.root, APP_DEV_BUILD_ARGS.join(" ")]]);
    expect(h.activity).to.deep.equal(["Premier build de l'app (rolldown)"]);
    expect(h.logs).to.deep.equal([
      ["yellow", "⚙ Premier build de l'app (rolldown)…"],
    ]);
    expect(h.out.join("")).to.match(/✓.*app construite \(\d+ms\)/u);
    expect(b.bootBuildVerdict).to.equal(undefined);
    b.replayBuildIssues();
    expect(h.logs).to.have.length(1);
  });

  it("échec sans dist : verdict rouge, sortie déversée, verdict gardé — puis rejoué UNE fois", async () => {
    const a = app("fail");
    const h = host();
    const b = builder(a.root, h);
    await b.ensureBuilt();
    const verdict =
      "build en ÉCHEC et AUCUN dist — le serveur ne peut pas démarrer. " +
      "Corrige l'erreur ci-dessous puis sauvegarde (rebuild automatique).";
    const written = h.out.join("");
    expect(written).to.include(verdict);
    expect(written).to.include("ERREUR de compilation : index.ts\n");
    expect(b.bootBuildVerdict).to.equal(verdict);
    const before = h.out.length;
    b.replayBuildIssues();
    expect(h.logs.slice(1)).to.deep.equal([
      ["red", "── rappel : le BUILD de démarrage avait un problème ──"],
      ["red", verdict],
      ["red", "── fin du rappel build (corrige puis sauvegarde) ──"],
    ]);
    // La fin de la sortie du build revient avec le rappel.
    expect(h.out.slice(before)).to.deep.equal([
      "ERREUR de compilation : index.ts\n",
    ]);
    b.replayBuildIssues();
    expect(h.logs).to.have.length(4);
  });

  it("échec avec un dist : démarrage annoncé sur le dist EXISTANT", async () => {
    const a = app("fail");
    mkdirSync(path.join(a.root, "dist"));
    writeFileSync(path.join(a.root, "dist", "index.js"), "");
    const h = host();
    const b = builder(a.root, h);
    await b.ensureBuilt();
    expect(b.bootBuildVerdict).to.match(
      /^build en ÉCHEC — démarrage sur le dist EXISTANT/u,
    );
    expect(h.logs[0]).to.deep.equal([
      "yellow",
      "⚙ Rebuild de l'app (rolldown)…",
    ]);
  });

  it("les modules locaux périmés se bâtissent d'abord, chacun dans SON dossier", async () => {
    const a = app("ok");
    for (const name of ["zeta", "beta", "alpha"]) {
      mkdirSync(path.join(a.root, "modules", name), { recursive: true });
      writeFileSync(
        path.join(a.root, "modules", name, "package.json"),
        `{"name":"${name}"}`,
      );
    }
    // Sans package.json : pas un module, rien à bâtir.
    mkdirSync(path.join(a.root, "modules", "notes"));
    freshDist(path.join(a.root, "modules", "zeta"));
    // Bâti pour la production (sans maps) : rebâti, sinon les piles restent sur le `.js`.
    freshDist(path.join(a.root, "modules", "beta"));
    rmSync(path.join(a.root, "modules", "beta", "dist", "index.js.map"));
    const h = host();
    const b = builder(a.root, h);
    await b.ensureBuilt();
    expect(b.bootBuildVerdict).to.equal(undefined);
    expect(h.out.join("")).to.match(/modules\/alpha construit \(\d+ms\)/u);
    expect(a.calls().map(([cwd]) => cwd)).to.deep.equal([
      path.join(a.root, "modules", "alpha"),
      path.join(a.root, "modules", "beta"),
      a.root,
    ]);
    expect(h.activity[0]).to.equal("Build du module modules/alpha (rolldown)");
  });
});

describe("DevBuilder — le rebuild d'un cycle", () => {
  it("source de l'app : rolldown à la racine, puis l'indicateur s'efface", async () => {
    const a = app("ok");
    const h = host(true);
    const ok = await builder(a.root, h).build(["src/index.ts"]);
    expect(ok).to.equal(true);
    expect(a.calls()).to.deep.equal([[a.root, APP_DEV_BUILD_ARGS.join(" ")]]);
    expect(h.activity).to.deep.equal(["rebuild app (rolldown)"]);
    // Terminal : l'indicateur s'anime sur une ligne réécrite, puis s'efface.
    expect(h.out[0]?.startsWith(ERASE_LINE)).to.equal(true);
    expect(h.out.at(-1)).to.equal(ERASE_LINE);
    const count = h.out.length;
    await delay(250);
    expect(h.out.length, "la minuterie est arrêtée").to.equal(count);
  });

  it("source d'un module : son dossier seulement, pas l'app", async () => {
    const a = app("ok");
    mkdirSync(path.join(a.root, "modules", "blog"), { recursive: true });
    const h = host();
    await builder(a.root, h).build(["modules/blog/src/x.ts"]);
    expect(a.calls().map(([cwd]) => cwd)).to.deep.equal([
      path.join(a.root, "modules", "blog"),
    ]);
  });

  it("échec : faux, l'étape figée en rouge, sa sortie déversée", async () => {
    const a = app("fail");
    const h = host();
    const ok = await builder(a.root, h).build(["src/index.ts"]);
    expect(ok).to.equal(false);
    const written = h.out.join("");
    expect(written).to.include("rebuild app (rolldown) en échec");
    expect(written).to.include("ERREUR de compilation : index.ts\n");
  });
});

describe("DevBuilder — l'arrêt d'un build en cours", () => {
  it("killBuild emporte l'ARBRE du build, et le build rend faux sans verdict", async () => {
    const a = app("hang");
    const h = host();
    const b = builder(a.root, h);
    b.supervise();
    const run = b.build(["src/index.ts"]);
    runs.push(run);
    const grandchild = await waitGrandchild(a.root, run);
    expect(alive(grandchild)).to.equal(true);
    h.state.stopping = true;
    await b.killBuild();
    expect(alive(grandchild), "petit-enfant mort à la fin de l'arrêt").to.equal(
      false,
    );
    expect(await run).to.equal(false);
    expect(h.out.join("")).not.to.include("en échec");
  }, 20_000);

  it("arrêt demandé : l'étape suivante ne part pas", async () => {
    const a = app("ok");
    const h = host();
    const b = builder(a.root, h);
    b.supervise();
    h.state.stopping = true;
    expect(await b.build(["src/index.ts"])).to.equal(false);
    expect(a.calls()).to.deep.equal([]);
  });

  it("build de démarrage tué par l'arrêt : ni verdict ni échec annoncé, l'étape suivante ne part pas", async () => {
    const a = app("hang");
    mkdirSync(path.join(a.root, "modules", "alpha"), { recursive: true });
    writeFileSync(
      path.join(a.root, "modules", "alpha", "package.json"),
      '{"name":"alpha"}',
    );
    const h = host();
    const b = builder(a.root, h);
    b.supervise();
    const run = b.ensureBuilt();
    runs.push(run);
    await waitGrandchild(a.root, run);
    h.state.stopping = true;
    await b.killBuild();
    await run;
    expect(b.bootBuildVerdict).to.equal(undefined);
    expect(h.out.join("")).not.to.include("ÉCHEC");
    // Le module seul : l'app, après lui, n'est pas lancée.
    expect(a.calls().map(([cwd]) => cwd)).to.deep.equal([
      path.join(a.root, "modules", "alpha"),
    ]);
  }, 20_000);

  // #972 : chaque sortie « arrêt demandé » arrête AUSSI la minuterie de
  // l'indicateur — laissée en route, elle réécrit la ligne courante pendant
  // tout l'arrêt, par-dessus les dernières lignes du serveur.
  it.each([
    ["rebuild d'un cycle", "build"],
    ["démarrage, dépôt du framework (turbo)", "repo"],
    ["démarrage autonome, module local", "module"],
    ["démarrage autonome, app", "app"],
  ] as const)(
    "arrêt pendant un build (%s) : l'indicateur s'efface, puis n'écrit plus rien",
    async (_label, kind) => {
      const a = kind === "repo" ? repo() : app();
      writeFileSync(path.join(a.root, "mode"), "hang");
      if (kind === "module") {
        mkdirSync(path.join(a.root, "modules", "alpha"), { recursive: true });
        writeFileSync(
          path.join(a.root, "modules", "alpha", "package.json"),
          '{"name":"alpha"}',
        );
      }
      const h = host(true);
      const b = builder(a.root, h);
      b.supervise();
      const run =
        kind === "build" ? b.build(["src/index.ts"]) : b.ensureBuilt();
      runs.push(run);
      await waitGrandchild(a.root, run);
      // L'indicateur tourne : sa minuterie a déjà réécrit la ligne.
      await until(() => h.out.length > 1);
      h.state.stopping = true;
      await b.killBuild();
      await run;
      // La ligne est rendue propre…
      expect(h.out.at(-1)).to.equal(ERASE_LINE);
      const written = h.out.length;
      await delay(250);
      // … et plus rien ne l'écrit : 250 ms, c'est trois images de l'indicateur.
      expect(h.out.slice(written)).to.deep.equal([]);
    },
    20_000,
  );

  it("build sourd à SIGTERM : l'indicateur se tait dès l'arrêt demandé, pas à la mort du build", async () => {
    // Sourd, le build survit 2 s au SIGTERM de `killBuild` : la minuterie ne
    // doit pas l'attendre (sous Windows, où `deaf` vaut `hang`, l'arbre meurt
    // aussitôt — le cas reste juste, sans la fenêtre).
    const a = app("deaf");
    const h = host(true);
    const b = builder(a.root, h);
    b.supervise();
    const run = b.build(["src/index.ts"]);
    runs.push(run);
    await waitGrandchild(a.root, run);
    await until(() => h.out.length > 1);
    h.state.stopping = true;
    const written = h.out.length;
    const kill = b.killBuild();
    await delay(300);
    // Pendant l'arrêt, plus aucune image : seul l'effacement de la ligne.
    expect(
      h.out.slice(written).filter((text) => text !== ERASE_LINE),
      "aucune image de l'indicateur pendant l'arrêt",
    ).to.deep.equal([]);
    await kill;
    expect(await run).to.equal(false);
  }, 30_000);

  it("sans superviseur, le build n'est pas retenu : l'arrêt ne l'atteint pas", async () => {
    // Hors supervision (`--no-watch`), le build reste dans le groupe du
    // terminal : c'est le Ctrl+C du terminal qui l'atteint, pas `killBuild`.
    const a = app("hang");
    const h = host();
    const b = builder(a.root, h);
    const run = b.build(["src/index.ts"]);
    runs.push(run);
    const grandchild = await waitGrandchild(a.root, run);
    await b.killBuild();
    await delay(200);
    expect(alive(grandchild), "le petit-enfant vit toujours").to.equal(true);
    expect(alive(await waitPid(path.join(a.root, "buildpid")))).to.equal(true);
  }, 20_000);

  it("forceKill : SIGKILL à l'arbre du build, sans l'attendre", async () => {
    const a = app("hang");
    const h = host();
    const b = builder(a.root, h);
    b.supervise();
    const run = b.build(["src/index.ts"]);
    runs.push(run);
    const grandchild = await waitGrandchild(a.root, run);
    b.forceKill();
    await until(() => !alive(grandchild));
    expect(await run).to.equal(false);
  }, 20_000);
});

/** Le build standard d'un paquet avec ses déclarations (`devBuildPlan.ts`). */
const STANDARD_BUILD =
  "rolldown -c rolldown.config.ts && tsgo -p tsconfig.declarations.json";

/**
 * Le dépôt du framework (`turbo.json` présent) et ses workspaces sous
 * `packages/` : `custom` au script maison (turbo), `std` au gabarit standard
 * (rolldown puis tsgo, sans turbo). `rolldown.config.ts` dit qu'un `dist` est
 * attendu, donc vérifié après le build de démarrage.
 */
function repo(options: { expectsDist?: boolean } = {}) {
  const a = app("ok");
  writeFileSync(path.join(a.root, "turbo.json"), "{}");
  writeFileSync(
    path.join(a.root, "package.json"),
    JSON.stringify({ name: "framework", workspaces: ["packages/*"] }),
  );
  for (const [dir, name, build] of [
    ["custom", "@x/custom", "node build.mjs"],
    ["std", "@x/std", STANDARD_BUILD],
  ] as const) {
    const ws = path.join(a.root, "packages", dir);
    mkdirSync(path.join(ws, "src", "deep"), { recursive: true });
    writeFileSync(
      path.join(ws, "package.json"),
      JSON.stringify({ name, scripts: { build } }),
    );
    if (options.expectsDist === true && dir === "custom")
      writeFileSync(path.join(ws, "rolldown.config.ts"), "");
  }
  return a;
}

describe("DevBuilder — le dépôt du framework (turbo)", () => {
  it("workspace au script maison : turbo, filtré sur lui ET ses dépendances — pas l'app", async () => {
    const a = repo();
    const h = host();
    const ok = await builder(a.root, h).build([
      "packages/custom/src/deep/a.ts",
      "packages/custom/src/b.ts",
    ]);
    expect(ok).to.equal(true);
    const calls = a.calls();
    expect(calls).to.have.length(1);
    const [cwd, args = ""] = calls[0] ?? [];
    expect(cwd).to.equal(a.root);
    expect(args).to.match(/^turbo .*\brun build\b/u);
    expect(args).to.include("--filter @x/custom...");
    expect(h.activity).to.deep.equal(["rebuild @x/custom"]);
  });

  it("workspace au gabarit standard : rolldown PUIS tsgo dans SON dossier, sans turbo", async () => {
    const a = repo();
    const h = host();
    await builder(a.root, h).build(["packages/std/src/a.ts"]);
    const ws = path.join(a.root, "packages", "std");
    expect(a.calls()).to.deep.equal([
      [ws, "-c rolldown.config.ts"],
      [ws, "tsgo -p tsconfig.declarations.json"],
    ]);
    expect(h.activity).to.deep.equal([
      "rebuild @x/std (rolldown)",
      "rebuild @x/std (types)",
    ]);
  });

  it("fichier de la racine : l'app seule, après les workspaces touchés", async () => {
    const a = repo();
    const h = host();
    await builder(a.root, h).build(["nodefony.config.ts", "packages/std/x.ts"]);
    expect(a.calls().map(([cwd, args]) => `${cwd} ${args}`)).to.deep.equal([
      `${path.join(a.root, "packages", "std")} -c rolldown.config.ts`,
      `${path.join(a.root, "packages", "std")} tsgo -p tsconfig.declarations.json`,
      `${a.root} ${APP_DEV_BUILD_ARGS.join(" ")}`,
    ]);
  });

  it("build de démarrage : la barre passe en construction, turbo puis l'app, verdict vert", async () => {
    const a = repo();
    const h = host();
    const b = builder(a.root, h);
    await b.ensureBuilt();
    expect(h.phases).to.deep.equal(["building"]);
    const calls = a.calls();
    expect(calls.map(([cwd]) => cwd)).to.deep.equal([a.root, a.root]);
    expect(calls[0]?.[1]).to.match(/^turbo .*\brun build\b/u);
    expect(calls[1]?.[1]).to.equal(APP_DEV_BUILD_ARGS.join(" "));
    expect(h.activity[0]).to.equal("Vérification du framework (turbo)");
    expect(h.out.join("")).to.match(/✓.*Framework prêt \(\d+ms\)/u);
    expect(b.bootBuildVerdict).to.equal(undefined);
  });

  it("dist toujours absent après turbo : rebuild forcé du seul manquant, puis verdict DÉGRADÉ gardé", async () => {
    const a = repo({ expectsDist: true });
    freshDist(a.root);
    const h = host();
    const b = builder(a.root, h);
    await b.ensureBuilt();
    const turbo = a.calls().map(([, args]) => args);
    expect(turbo).to.have.length(2);
    expect(turbo[1]).to.match(/\brun build --force --filter @x\/custom$/u);
    expect(h.activity[0]).to.equal(
      "Build du framework — 1 dist manquant(s) : @x/custom",
    );
    expect(b.bootBuildVerdict).to.equal(
      "dist TOUJOURS absent : @x/custom — ces modules ne se chargeront pas " +
        "(app DÉGRADÉE). Corrige puis `npm run build`.",
    );
  });
});
