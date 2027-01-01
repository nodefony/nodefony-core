import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createHttpHarness } from "@nodefony/framework/testing";
import type { IHttpHarness } from "@nodefony/framework/testing";
import { rolldown } from "rolldown";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  mediaLiveConfigSchema,
  mediaRecordingsConfigSchema,
} from "../nodefony";
import type { IMediaLive } from "../nodefony";
import { DOCS, MEDIA, sourceOf, split } from "./mediaExamples";

/**
 * Les pages « Servir un direct » et « Relire des enregistrements » se
 * recopient : leur code TOURNE ici, extrait des pages. Une petite application
 * Nodefony est écrite dans un dossier temporaire, bâtie, démarrée (vraies
 * routes, vraie injection, requêtes HTTP réelles sans port), avec le vrai
 * ffmpeg et une source de synthèse.
 *
 * Ce qui change des pages, et rien d'autre : l'adresse de la source, la ligne
 * `declare function startEncoder` (un import), et la route copiée pour les
 * archives, comme la page le demande. Le paquet `@nodefony/media` est bâti
 * depuis la lib, avec un module d'accueil réduit à ses deux services.
 *
 * Par défaut la source débite quatre fois trop vite et la grâce est courte.
 * `NF_DOC_REALTIME=1` : vitesse réelle, et la configuration de la page.
 *
 * Sans ffmpeg (avec libx264) ou sans ffprobe, ce qui tourne s'annonce SAUTÉ,
 * en nommant l'outil absent.
 */
const REALTIME = process.env["NF_DOC_REALTIME"] === "1";
const run = promisify(execFile);
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Ce que l'outil répond ; `""` s'il est absent. */
function answer(tool: string, option: string): string {
  try {
    return execFileSync(tool, [option], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}
const MISSING: readonly string[] = [
  ...(answer("ffmpeg", "-encoders").includes("libx264")
    ? []
    : ["ffmpeg avec libx264"]),
  ...(answer("ffprobe", "-version") === "" ? ["ffprobe"] : []),
];

const blocks = (page: string, language: string): string[] =>
  split(page, readFileSync(path.join(DOCS, page), "utf8"))
    .blocks.filter((b) => b.language === language)
    .map((b) => b.code);
/** Le seul bloc de la page qui porte ce texte. */
function block(page: string, mark: string, language = "ts"): string {
  const [found, ...others] = blocks(page, language).filter((b) =>
    b.includes(mark),
  );
  if (found === undefined || others.length > 0)
    throw new Error(`${page} : un bloc attendu avec « ${mark} »`);
  return found;
}
/** Remplace, et refuse de ne rien remplacer : la page a changé. */
function swap(code: string, from: string, to: string): string {
  if (!code.includes(from)) throw new Error(`absent de la page : ${from}`);
  return code.replaceAll(from, () => to);
}
/** L'objet donné à `use("@nodefony/media", …)` dans la page. */
function configOf(page: string): Record<string, unknown> {
  const code = block(page, "use(", "js");
  const json = /\{[\s\S]*\}/u.exec(code)?.[0].replace(/(\w+):/gu, '"$1":');
  return JSON.parse(json ?? "null") as Record<string, unknown>;
}

const LIVE = "servir-un-direct.md";
const ARCHIVE = "relire-des-enregistrements.md";
const DECLARED = /^declare function startEncoder[^;]*;.*$/mu;

function writeApp(root: string, input: string): void {
  const files: Record<string, string> = {
    "startEncoder.ts": block(LIVE, "export async function startEncoder("),
    "StageLiveService.ts": swap(
      block(LIVE, "class StageLiveService"),
      "rtmp://127.0.0.1:1935/live/stage",
      input,
    ).replace(DECLARED, 'import { startEncoder } from "./startEncoder";'),
    "StageLiveController.ts": block(LIVE, "class StageLiveController"),
    "indexOf.ts": block(ARCHIVE, "function indexOf"),
    "ArchiveService.ts": block(ARCHIVE, "class ArchiveService"),
    "ArchiveController.ts": [
      ["StageLive", "Archive"],
      ["/api/live", "/api/archive"],
      ["stage-live", "archive"],
    ].reduce(
      (code, [from = "", to = ""]) => swap(code, from, to),
      block(LIVE, "class StageLiveController"),
    ),
    "nodefony.config.ts": `import { defineConfig, use } from "nodefony";
export default defineConfig(() => ({
  modules: [
    use("@nodefony/http"),
    use("@nodefony/framework"),
    use("@nodefony/media", ${JSON.stringify(settings())}),
  ],
}));`,
    "index.ts": `import { Module, services } from "nodefony";
import type { Kernel } from "nodefony";
import { controllers } from "@nodefony/framework";
import config from "./nodefony.config";
import { StageLiveService } from "./StageLiveService";
import { StageLiveController } from "./StageLiveController";
import { ArchiveService } from "./ArchiveService";
import { ArchiveController } from "./ArchiveController";
@services([StageLiveService, ArchiveService])
@controllers([StageLiveController, ArchiveController])
class App extends Module {
  constructor(kernel: Kernel) {
    super("app", kernel, import.meta.url, config);
  }
}
export default App;`,
    "package.json": JSON.stringify({
      name: "doc-run",
      version: "1.0.0",
      type: "module",
      main: "dist/index.js",
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { experimentalDecorators: true },
    }),
  };
  for (const [name, code] of Object.entries(files))
    writeFileSync(path.join(root, name), code);
}

/** Les clés de la page ; hors temps réel, les seules attentes sont raccourcies. */
function settings(): Record<string, unknown> {
  const { live } = configOf(LIVE);
  return {
    live: REALTIME
      ? live
      : {
          ...(live as object),
          graceMs: 1_000,
          tickMs: 200,
          restartDelayMs: 200,
        },
    ...configOf(ARCHIVE),
  };
}

async function bundle(
  root: string,
  input: Record<string, string>,
  dir: string,
): Promise<void> {
  const built = await rolldown({
    input,
    platform: "node",
    tsconfig: path.join(root, "tsconfig.json"),
    external: (id) =>
      !id.startsWith("@oxc-project/") && // l'aide des décorateurs : embarquée
      !id.startsWith(".") &&
      !path.isAbsolute(id),
  });
  await built.write({ dir, format: "esm" });
  await built.close();
}

/** Le `node_modules` où Node trouve les paquets d'un dossier, en remontant. */
function modulesOf(from: string): string {
  for (let dir = from; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const modules = path.join(dir, "node_modules");
    if (existsSync(path.join(modules, "nodefony"))) return modules;
  }
  throw new Error(`nodefony introuvable depuis ${from}`);
}

/**
 * Les paquets de l'application, plus `@nodefony/media`. Dans le module
 * d'accueil, c'est le VRAI paquet, bâti ; ici, il est bâti depuis la lib.
 */
async function installMedia(root: string): Promise<void> {
  if (existsSync(path.join(MEDIA, "../package.json"))) {
    symlinkSync(modulesOf(MEDIA), path.join(root, "node_modules"));
    return;
  }
  const installed = path.resolve("node_modules");
  const modules = path.join(root, "node_modules");
  const scope = path.join(modules, "@nodefony");
  const media = path.join(scope, "media");
  mkdirSync(path.join(media, "dist"), { recursive: true });
  for (const name of readdirSync(installed))
    if (name !== "@nodefony" && !name.startsWith("."))
      symlinkSync(path.join(installed, name), path.join(modules, name));
  for (const name of readdirSync(path.join(installed, "@nodefony")))
    if (name !== "media")
      symlinkSync(
        path.join(installed, "@nodefony", name),
        path.join(scope, name),
      );
  const host = path.join(root, "media.ts");
  writeFileSync(
    host,
    `import { Module, services } from "nodefony";
import type { Kernel } from "nodefony";
import { MediaLiveService, MediaRecordingsService } from ${JSON.stringify(sourceOf("."))};
@services([MediaLiveService, MediaRecordingsService])
export default class MediaModule extends Module {
  constructor(kernel: Kernel) {
    super("media", kernel, import.meta.url, {});
  }
}`,
  );
  writeFileSync(
    path.join(media, "package.json"),
    JSON.stringify({
      name: "@nodefony/media",
      version: "0.0.0",
      type: "module",
      main: "./dist/index.js",
      exports: {
        ".": "./dist/index.js",
        "./server": "./dist/server.js",
        "./package.json": "./package.json",
      },
    }),
  );
  const server = sourceOf("server") ?? "";
  await bundle(root, { index: host, server }, path.join(media, "dist"));
}

/** La date de la première image d'un `.ts`, en secondes. */
async function firstPicture(ts: string): Promise<number> {
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-of",
    "csv=p=0",
    "-read_intervals",
    "%+#1",
    "-show_entries",
    "packet=pts_time",
    ts,
  ]);
  return Number(stdout.split("\n")[0]?.replace(",", ""));
}

const viewers = { first: "viewer-1", second: "viewer-2" };
const numbers = (list: string): number[] =>
  [...list.matchAll(/seg_(\d+)\.ts/gu)].map((m) => Number(m[1]));
/** Tout ce que CE processus lance : Node l'annonce, le code de la page reste intact. */
const children = new Set<ChildProcess>();
const watch = (message: unknown): void => {
  children.add((message as { process: ChildProcess }).process);
};
/** Les encodeurs de la page encore en vie : les ffmpeg vers `live.m3u8`. */
const encoders = (): ChildProcess[] =>
  [...children].filter(
    (child) =>
      child.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null &&
      child.spawnargs.at(-1)?.endsWith("live.m3u8") === true,
  );
async function until<T>(
  what: string,
  ms: number,
  probe: () => Promise<T | null>,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > end) throw new Error(`jamais vu : ${what}`);
    await sleep(100);
  }
}

describe("les pages du serveur, sans rien lancer", () => {
  it("les réglages montrés sont acceptés par les services", () => {
    const live = mediaLiveConfigSchema.parse(configOf(LIVE)["live"]);
    expect(live).toEqual(mediaLiveConfigSchema.parse({}));
    const recordings = configOf(ARCHIVE)["recordings"];
    expect(mediaRecordingsConfigSchema.parse(recordings)).toEqual(
      mediaRecordingsConfigSchema.parse({}),
    );
  });
});

const RUNS = "les pages du serveur tournent telles qu'écrites";
const TITLE =
  MISSING.length === 0 ? RUNS : `${RUNS} (absent : ${MISSING.join(", ")})`;

describe.skipIf(MISSING.length > 0)(TITLE, () => {
  let root = "";
  let file = "";
  const feeds = new Set<ChildProcess>();
  // La source en direct : `ffmpeg -re` à chaque connexion.
  const source = createServer((_req, res) => {
    const speed = REALTIME ? "1" : "4";
    const feed = spawn(
      "ffmpeg",
      ["-v", "error", "-readrate", speed, "-i", file, "-c", "copy"].concat([
        "-f",
        "mpegts",
        "pipe:1",
      ]),
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    feeds.add(feed);
    feed.once("exit", () => feeds.delete(feed));
    res.once("close", () => feed.kill("SIGKILL"));
    feed.stdout.pipe(res);
  });
  let app: IHttpHarness;

  const get = (url: string) => app.request("GET", url);
  const entry = (viewer: string) =>
    get(`/api/live/stage/index.m3u8?viewer=${viewer}`);
  const lives = () => app.kernel.get<IMediaLive>("mediaLive")?.lives() ?? [];
  /** Le morceau se décode sans une erreur, image et son compris. */
  async function decodes(bytes: Uint8Array, name: string): Promise<string> {
    const target = path.join(root, name);
    writeFileSync(target, bytes);
    const { stderr } = await run("ffmpeg", [
      "-v",
      "error",
      "-i",
      target,
      "-map",
      "0:v",
      "-map",
      "0:a",
      "-f",
      "null",
      "-",
    ]);
    return stderr;
  }

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "doc-run-")));
    file = path.join(root, "source.ts");
    subscribe("child_process", watch);
    await run("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=25",
      "-f",
      "lavfi",
      "-i",
      "sine=r=48000",
      "-t",
      "120",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-g",
      "25",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      file,
    ]);
    await new Promise<void>((resolve) => {
      source.listen(0, "127.0.0.1", resolve);
    });
    const { port } = source.address() as AddressInfo;
    writeApp(root, `http://127.0.0.1:${port}/stage.ts`);
    await installMedia(root);
    await bundle(
      root,
      {
        index: path.join(root, "index.ts"),
        // À part : l'importer ne recharge pas les services de l'application.
        indexOf: path.join(root, "indexOf.ts"),
      },
      path.join(root, "dist"),
    );
    app = await createHttpHarness({ root, externalServices: false });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    unsubscribe("child_process", watch);
    for (const feed of feeds) feed.kill("SIGKILL");
    source.closeAllConnections();
    source.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("le direct : partagé, relancé, arrêté après la grâce", async () => {
    expect((await get("/api/live/unknown/index.m3u8")).status).toBe(404);
    expect(encoders()).toHaveLength(0);

    // Deux spectateurs, un encodeur.
    const asked = Date.now();
    const [one, two] = await Promise.all([
      entry(viewers.first),
      entry(viewers.second),
    ]);
    expect([one.status, two.status]).toEqual([200, 200]);
    const openedMs = Date.now() - asked;
    const [encoder, ...others] = encoders();
    expect(others).toHaveLength(0);
    expect(lives()).toMatchObject([{ viewers: 2, present: 2, failures: 0 }]);
    const segment = /^seg_.*$/mu.exec(one.text())?.[0] ?? "";
    const piece = await get(`/api/live/stage/${segment}`);
    expect(piece.status).toBe(200);
    expect(await decodes(piece.body, "live.ts")).toBe("");

    // Relance : jamais de 404, et les numéros continuent.
    const before = Math.max(...numbers((await entry(viewers.first)).text()));
    if (encoder === undefined) throw new Error("aucun encodeur");
    encoder.kill("SIGKILL");
    const statuses = new Set<number>();
    const after = await until("la relance", 30_000, async () => {
      const list = await entry(viewers.first);
      await entry(viewers.second);
      statuses.add(list.status);
      const last = Math.max(0, ...numbers(list.text()));
      return last > before + 1 ? list.text() : null;
    });
    expect([...statuses].filter((s) => s !== 200 && s !== 503)).toEqual([]);
    expect(Math.min(...numbers(after))).toBeGreaterThan(0);
    const [second] = encoders();
    expect(second?.pid).toBeDefined();
    expect(second?.pid).not.toBe(encoder.pid);

    // Départ de tous : l'encodeur s'arrête après la grâce.
    const left = Date.now();
    await until("l'arrêt", 40_000, () =>
      Promise.resolve(encoders().length === 0 ? true : null),
    );
    const grace = REALTIME ? 20_000 : 1_000;
    expect(Date.now() - left).toBeGreaterThanOrEqual(grace - 300);
    expect(lives()).toEqual([]);
    console.info(
      `direct : ouvert en ${openedMs} ms ; relance ${[...statuses].join("/")}, segment ${before} puis ${numbers(after).join(",")} ; arrêt ${Date.now() - left} ms après le dernier départ`,
    );
  }, 120_000);

  it("l'enregistrement : durée entière, puis un saut", async () => {
    const built = (await import(
      pathToFileURL(path.join(root, "dist/indexOf.js")).href
    )) as {
      indexOf(path: string): Promise<{ ms: number; offsetBytes: number }[]>;
    };
    const keyframes = await built.indexOf(file);
    expect(keyframes).toHaveLength(120);
    app.kernel
      .get<{ catalog: Map<string, unknown> }>("archive")
      ?.catalog.set("42", { path: file, keyframes });

    expect((await get("/api/archive/7/index.m3u8")).status).toBe(404);
    const list = (await get("/api/archive/42/index.m3u8?entry=1")).text();
    const durations = [...list.matchAll(/#EXTINF:([\d.]+)/gu)].map((m) =>
      Number(m[1]),
    );
    expect(durations.slice(0, 2)).toEqual([2, 6]);
    expect(durations.reduce((a, b) => a + b, 0)).toBeCloseTo(120, 0);

    // Saut vers la minute : le morceau qui la porte, et lui seul.
    let start = 0;
    const rank = durations.findIndex((d) => (start += d) > 60);
    start -= durations[rank] ?? 0;
    const name = list.split("\n").filter((l) => l.includes(".ts"))[rank] ?? "";
    const piece = await get(`/api/archive/42/${name}`);
    expect(piece.status).toBe(200);
    expect(await decodes(piece.body, "jump.ts")).toBe("");
    const [origin, shown] = [
      await firstPicture(file),
      await firstPicture(path.join(root, "jump.ts")),
    ];
    expect(shown - origin).toBeCloseTo(start, 2);
    const part = await app.request("GET", `/api/archive/42/${name}`, {
      headers: { range: "bytes=0-187" },
    });
    expect([part.status, part.body.length]).toEqual([206, 188]);
    console.info(
      `enregistrement : ${durations.length} morceaux, saut à ${start} s`,
    );
  }, 60_000);
});
