#!/usr/bin/env node
/**
 * La lib dans de VRAIS navigateurs : Safari, Firefox, et Chrome en témoin.
 *
 *   node tests/benches/browsers/run.mjs --chrome | --safari | --firefox [nom]
 *
 *   [nom]      un essai (`mixer/blocked`) ou une page (`mixer`) ; défaut : tout
 *   --window   Chrome et Firefox dans une fenêtre, au lieu de sans écran
 *   --list     la liste des essais
 *
 * Sortie 1 si un essai échoue. Voir README.md.
 */
import { spawn } from "node:child_process";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { parseArgs } from "node:util";
import { build } from "vite";
import { checkLive, checkSamples, checkTake } from "./check.mjs";
import { LIVE, makeMedia } from "./media.mjs";

/** Chaque essai, et ce que le lanceur relit des fichiers déposés. */
const CASES = {
  "mixer/preview-worker": null,
  "mixer/preview-page": null,
  "mixer/bars": null,
  "mixer/blocked": null,
  "mixer/context-worker": null,
  "mixer/context-page": null,
  "deinterlace/reference": null,
  "deinterlace/pause": null,
  "deinterlace/zap": null,
  "deinterlace/hidden": null,
  "take/worker": checkTake,
  "take/page": checkTake,
  "take/failure": null,
  "live/decode": checkLive,
  "live/element": checkLive,
  "file/whole": null,
  "file/live": null,
  "player/hls": null,
  "sound/dynamics": checkSamples,
  "sound/voice": null,
  "sound/binaural": null,
  "sound/meters": null,
};
/** Patience d'un essai (s) : une borne de vie, pas un critère. */
const LIMIT_S = 90;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    chrome: { type: "boolean", default: false },
    safari: { type: "boolean", default: false },
    firefox: { type: "boolean", default: false },
    window: { type: "boolean", default: false },
    list: { type: "boolean", default: false },
  },
});
const asked = ["chrome", "safari", "firefox"].filter((b) => values[b]);
const wanted = Object.keys(CASES).filter(
  (name) =>
    positionals.length === 0 ||
    positionals.some((p) => name === p || name.startsWith(`${p}/`)),
);
if (values.list || asked.length !== 1 || wanted.length === 0) {
  console.log(Object.keys(CASES).join("\n"));
  if (!values.list)
    console.error(
      "\nun navigateur (--chrome, --safari ou --firefox), et un essai connu",
    );
  process.exit(values.list ? 0 : 2);
}
const browser = asked[0];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const cache = join(tmpdir(), "nodefony-browsers-bench");
const media = join(cache, "media");
const uploads = join(cache, "uploads", browser);
mkdirSync(uploads, { recursive: true });
makeMedia(media);
const dist = mkdtempSync(join(cache, "dist-"));

/**
 * Ce qu'il faut défaire, dans l'ordre inverse, quoi qu'il arrive.
 * @type {(() => unknown)[]}
 */
const undo = [() => rmSync(dist, { recursive: true, force: true })];
const cleanup = async () => {
  for (let f = undo.pop(); f !== undefined; f = undo.pop())
    try {
      await f();
    } catch {
      // Déjà parti.
    }
};
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => void cleanup().finally(() => process.exit(130)));

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mp4": "video/mp4",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
};

/** Les directs ouverts : leur adresse, et l'instant où ils ont commencé. */
const lives = new Map();
/** La liste d'un direct : trois segments d'abord, puis un de plus à son heure. */
function livePlaylist(pathname) {
  if (!lives.has(pathname)) lives.set(pathname, Date.now());
  const age = (Date.now() - lives.get(pathname)) / 1000;
  const end = Math.min(
    LIVE.seconds / LIVE.segment,
    3 + Math.floor(age / LIVE.segment),
  );
  const first = Math.max(0, end - 6);
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${LIVE.segment}`,
    `#EXT-X-MEDIA-SEQUENCE:${first}`,
    ...Array.from(
      { length: end - first },
      (_, i) => `#EXTINF:${LIVE.segment}.0,\n/media/live/${first + i}.ts`,
    ),
    "",
  ].join("\n");
}

/** Le serveur : les pages, les médias (plages : Safari les exige), les dépôts. */
async function serve() {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://x");
    if (req.method === "PUT" && pathname.startsWith("/upload/")) {
      const name = pathname.slice(8).replaceAll(/[^\w.-]/gu, "");
      req
        .pipe(createWriteStream(join(uploads, name)))
        .on("finish", () => res.writeHead(201).end());
      return;
    }
    if (pathname.startsWith("/live/")) {
      res
        .writeHead(200, {
          "content-type": TYPES[".m3u8"],
          "cache-control": "no-store",
        })
        .end(livePlaylist(pathname));
      return;
    }
    const root = pathname.startsWith("/media/") ? cache : dist;
    const file = normalize(join(root, pathname));
    if (
      !file.startsWith(root) ||
      !existsSync(file) ||
      !statSync(file).isFile()
    ) {
      res.writeHead(404).end();
      return;
    }
    const { size } = statSync(file);
    const head = {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    };
    const range = /^bytes=(\d+)-(\d*)$/u.exec(req.headers.range ?? "");
    const from = range === null ? 0 : Number(range[1]);
    const to = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(range === null ? 200 : 206, {
      ...head,
      "content-length": to - from + 1,
      ...(range === null
        ? {}
        : { "content-range": `bytes ${from}-${to}/${size}` }),
    });
    createReadStream(file, { start: from, end: to }).pipe(res);
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  undo.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

/** Un processus à nous : arrêté par son identifiant, attendu. */
function launch(binary, args) {
  const child = spawn(binary, args, { stdio: "ignore" });
  const gone = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", resolve);
  });
  return async () => {
    child.kill();
    const late = setTimeout(() => child.kill("SIGKILL"), 4000);
    await gone;
    clearTimeout(late);
  };
}

const profile = () => {
  const dir = mkdtempSync(join(cache, "profile-"));
  undo.push(() =>
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    }),
  );
  return dir;
};

/** Un protocole à messages numérotés sur une WebSocket (CDP, BiDi). */
async function connect(url) {
  for (let i = 0; i < 80; i++) {
    const socket = await new Promise((resolve) => {
      const ws = new WebSocket(url);
      ws.addEventListener("open", () => resolve(ws));
      ws.addEventListener("error", () => resolve(null));
    });
    if (socket === null) {
      await wait(250);
      continue;
    }
    let id = 0;
    const pending = new Map();
    socket.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    });
    undo.push(() => socket.close());
    return (method, params = {}) =>
      new Promise((resolve, reject) => {
        const n = ++id;
        const timer = setTimeout(
          () => reject(new Error(`${method} : sans réponse`)),
          30_000,
        );
        pending.set(n, (m) => {
          clearTimeout(timer);
          if (m.error === undefined) resolve(m.result);
          else
            reject(
              new Error(
                `${method} : ${m.error.message ?? m.message ?? m.error}`,
              ),
            );
        });
        socket.send(JSON.stringify({ id: n, method, params }));
      });
  }
  throw new Error("le navigateur n'ouvre pas son port");
}

// Un pilote : open(url), read() (l'état `R`), hide(), show(), close().

async function chrome() {
  const port = 9300 + Math.floor(Math.random() * 600);
  undo.push(
    launch("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile()}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      "--window-size=1200,900",
      ...(values.window ? [] : ["--headless=new"]),
      "about:blank",
    ]),
  );
  const http = async (path) => {
    for (let i = 0; i < 60; i++) {
      const r = await fetch(`http://127.0.0.1:${port}${path}`).catch(
        () => null,
      );
      if (r !== null) return r.json();
      await wait(250);
    }
    throw new Error("Chrome n'ouvre pas son port");
  };
  const version = await http("/json/version");
  const send = await connect(version.webSocketDebuggerUrl);
  let page = null;
  let target = null;
  let front = null;
  return {
    version: version.Browser,
    async open(url) {
      target = (await send("Target.createTarget", { url })).targetId;
      page = await connect(`ws://127.0.0.1:${port}/devtools/page/${target}`);
    },
    async read() {
      const r = await page("Runtime.evaluate", {
        expression: "JSON.stringify(globalThis.R ?? null)",
      });
      return JSON.parse(r.result.value ?? "null");
    },
    async hide() {
      front = (await send("Target.createTarget", { url: "about:blank" }))
        .targetId;
    },
    async show() {
      await send("Target.activateTarget", { targetId: target });
      await send("Target.closeTarget", { targetId: front });
    },
    close: () => send("Target.closeTarget", { targetId: target }),
  };
}

async function firefox() {
  const port = 9900 + Math.floor(Math.random() * 90);
  const dir = profile();
  const prefs = {
    "media.autoplay.default": 0,
    "media.volume_scale": "0.0",
    "browser.shell.checkDefaultBrowser": false,
    "datareporting.policy.dataSubmissionEnabled": false,
    "browser.aboutwelcome.enabled": false,
    "app.update.enabled": false,
  };
  writeFileSync(
    join(dir, "user.js"),
    Object.entries(prefs)
      .map(([k, v]) => `user_pref("${k}", ${JSON.stringify(v)});`)
      .join("\n"),
  );
  undo.push(
    launch("/Applications/Firefox.app/Contents/MacOS/firefox", [
      ...(values.window ? [] : ["--headless"]),
      "--remote-debugging-port",
      String(port),
      "--profile",
      dir,
      "--no-remote",
      "--new-instance",
      "about:blank",
    ]),
  );
  const send = await connect(`ws://127.0.0.1:${port}/session`);
  const session = await send("session.new", { capabilities: {} });
  let context = null;
  let front = null;
  const tab = async () =>
    (await send("browsingContext.create", { type: "tab" })).context;
  return {
    version: `Firefox ${session.capabilities.browserVersion}`,
    async open(url) {
      context = await tab();
      await send("browsingContext.activate", { context });
      await send("browsingContext.navigate", {
        context,
        url,
        wait: "interactive",
      });
    },
    async read() {
      const r = await send("script.evaluate", {
        expression: "JSON.stringify(globalThis.R ?? null)",
        target: { context },
        awaitPromise: false,
      });
      return JSON.parse(r.result?.value ?? "null");
    },
    async hide() {
      front = await tab();
      await send("browsingContext.activate", { context: front });
    },
    async show() {
      await send("browsingContext.activate", { context });
      await send("browsingContext.close", { context: front });
    },
    close: () => send("browsingContext.close", { context }),
  };
}

async function safari() {
  const port = 4500 + Math.floor(Math.random() * 400);
  undo.push(launch("safaridriver", ["-p", String(port)]));
  await wait(1500);
  const call = async (method, path, body) => {
    const r = await fetch(`http://localhost:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const { value } = await r.json();
    if (value?.error) throw new Error(`${value.error} : ${value.message}`);
    return value;
  };
  let session = null;
  const RECT = { x: 0, y: 30, width: 1100, height: 850 };
  const end = async () => {
    const path = session;
    session = null;
    if (path !== null) await call("DELETE", path);
  };
  undo.push(end);
  const driver = {
    version: "Safari",
    // Une session, donc une fenêtre, par essai : Safari garde la page quittée.
    async open(url) {
      const s = await call("POST", "/session", {
        capabilities: { alwaysMatch: { browserName: "safari" } },
      });
      session = `/session/${s.sessionId}`;
      driver.version = `Safari ${s.capabilities.browserVersion}`;
      await call("POST", `${session}/window/rect`, RECT);
      await call("POST", `${session}/url`, { url: `${url}&click` });
      for (let i = 0; i < 40 && !(await driver.read())?.ready; i++)
        await wait(250);
      // Un vrai clic : le geste que Safari exige pour le son.
      const button = await call("POST", `${session}/element`, {
        using: "css selector",
        value: "#go",
      });
      await call(
        "POST",
        `${session}/element/${Object.values(button)[0]}/click`,
        {},
      );
    },
    read: () =>
      call("POST", `${session}/execute/sync`, {
        script: "return JSON.parse(JSON.stringify(globalThis.R ?? null));",
        args: [],
      }),
    hide: () => call("POST", `${session}/window/minimize`, {}),
    show: () => call("POST", `${session}/window/rect`, RECT),
    close: end,
  };
  return driver;
}

/** Joue un essai ; rend son état final. */
async function play(driver, origin, name) {
  await driver.open(`${origin}/index.html?case=${name}`);
  let state = null;
  let served = null;
  for (const end = Date.now() + LIMIT_S * 1000; Date.now() < end;) {
    await wait(250);
    state = await driver.read();
    if (state?.done) return state;
    const want = state?.want ?? null;
    if (want !== served) {
      served = want;
      if (want === "hidden") await driver.hide();
      if (want === "visible") await driver.show();
    }
  }
  return { ...state, error: `pas fini en ${LIMIT_S} s` };
}

let failed = 0;
try {
  await build({
    configFile: false,
    root: import.meta.dirname,
    base: "./",
    logLevel: "error",
    build: { outDir: dist, emptyOutDir: true, target: "es2022", minify: false },
    worker: { format: "es" },
  });
  const origin = await serve();
  const driver = await { chrome, firefox, safari }[browser]();
  for (const name of wanted) {
    let state;
    try {
      state = await play(driver, origin, name);
    } catch (e) {
      state = { error: `la page est tombée : ${e.message}` };
    }
    await driver.close().catch(() => undefined);
    const checks = [...(state.checks ?? [])];
    if (!state.error && !state.skipped && CASES[name] !== null)
      try {
        checks.push(...CASES[name](uploads, join(cache, "uploads", "chrome")));
      } catch (e) {
        checks.push({
          name: "relecture du fichier",
          ok: false,
          got: e.message,
        });
      }
    const red = checks.filter((c) => !c.ok);
    const ok = !state.error && red.length === 0 && checks.length > 0;
    const mark = state.skipped ? "–" : ok ? "✓" : "✗";
    if (mark === "✗") failed++;
    console.log(`${mark} ${name} · ${driver.version}`);
    if (state.skipped) console.log(`    non essayable : ${state.skipped}`);
    if (state.error)
      console.log(`    ${state.error.replaceAll("\n", "\n    ")}`);
    for (const c of checks)
      console.log(
        `    ${c.ok ? "·" : "✗"} ${c.name} : ${JSON.stringify(c.got)}`,
      );
    for (const [k, v] of Object.entries(state.info ?? {}))
      console.log(`    (${k} : ${JSON.stringify(v)})`);
  }
} finally {
  await cleanup();
}
console.log(failed === 0 ? "aucun échec" : `${failed} essai(s) en échec`);
process.exit(failed === 0 ? 0 : 1);
