/**
 * Les bancs du mélangeur d'images (ADR D16) — rejouables, dans un VRAI
 * navigateur affiché (le GPU de la machine, pas un rendu logiciel).
 *
 *   node frontend/src/tests/benches/mixer/run.mjs <banc> [options]
 *
 *   <banc>          une page `<banc>.page.*` de ce dossier (voir README.md)
 *   --safari        Safari par `safaridriver` (livré avec macOS ; une fois :
 *                   `safaridriver --enable`, et « Autoriser l'automatisation
 *                   à distance » dans Safari) ; défaut : Chrome
 *   --front         Safari : sa fenêtre passe devant, et y repasse si une autre
 *                   application la recouvre (recouverte, la page est cachée
 *                   et ses vidéos muettes s'arrêtent) ; à la fin, la place
 *                   est rendue à l'application qui était devant
 *   --firefox       Firefox par WebDriver BiDi, profil jetable ; sa fenêtre doit
 *                   rester visible (recouverte, il cesse de donner les images)
 *   --q <a,b>       les variantes, séparées par des virgules (chacune une
 *                   requête : `worker=0&rec=1`) ; défaut : celles du banc
 *   --times <n>     rejoue la suite des variantes n fois, et rend le bilan
 *                   (verts sur total) des bancs qui rendent un verdict
 *   --chrome <ch>   Chrome à lancer (défaut : NF_CHROME, sinon celui
 *                   de /Applications)
 *
 * Les vidéos de test sont GÉNÉRÉES par ffmpeg (mire `testsrc2`, 20 s, 25 i/s :
 * a.mp4 1920×1080, b.mp4 1440×1080 affichée 1920 — pixels 4:3) dans
 * `<tmpdir>/nodefony-mixer-bench/`, une fois ; les pages y sont construites
 * par Vite à chaque lancement.
 *
 * Avant de croire un chiffre : la charge de la machine est affichée d'abord
 * (une pile Docker ou un autre navigateur qui anime faussent tout), et un
 * chiffre de banc se confirme dans la console réelle (`consoleTake.mjs
 * --no-debugbar --trace`).
 */
import { execFileSync, spawn } from "node:child_process";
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
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";
import { checkComposition } from "./composition.check.mjs";
import { checkBars } from "./bars.check.mjs";
import { checkSync } from "./sync.check.mjs";

const BENCHES = {
  mixer: { q: "worker=1,worker=0,worker=1&rec=1", timeoutS: 40 },
  output: { q: "", timeoutS: 30 },
  readback: { q: "", timeoutS: 40 },
  copy: { q: "", timeoutS: 30 },
  compose: {
    q: "mode=worker&emit=1,mode=worker2d&emit=1,mode=main&emit=1",
    timeoutS: 30,
  },
  encoder: {
    q: "src=gl,src=2d,src=cpu,src=video,src=relay,src=gl&cap=1",
    timeoutS: 30,
  },
  channel: {
    q: "via=port,via=self,via=port&mode=clone,via=port&mode=reframe,via=port&mode=buffer",
    timeoutS: 25,
  },
  meters: {
    q: "mode=canvas,mode=webgl,mode=css",
    timeoutS: 10,
    threads: true,
  },
  // `diff` en dernier : il tue la page dans Safari 27.2.
  webkit: { q: "ts=once,ts=same,ts=clone,ts=diff", timeoutS: 20 },
  // ADR D18. `real` : Chrome tel qu'il est (onglet caché bridé) ; `hide` : un
  // onglet ouvert devant à mi-parcours. La durée (`s=`) s'ajoute au délai.
  clock: { q: "s=120", timeoutS: 30, real: true, hide: true },
  // ADR D19 : la mire et le PLUGE exacts à la sortie, puis relus dans la prise.
  bars: {
    q: "worker=1,worker=0,worker=1&from=fade,worker=0&from=fade",
    timeoutS: 40,
    check: checkBars,
  },
  // ADR D18 étape 3c : SORTIE CALÉE et LANCER de la console, image par image.
  cued: {
    q: "mode=exit&phase=0,mode=exit&phase=0.5,mode=launch&phase=0,mode=launch&phase=0.5",
    timeoutS: 30,
  },
  // ADR D19 étape 5 : le décompte de la console, mode Direct, image par image.
  countdown: {
    q: "case=file,case=tc,case=canvas,case=notready,case=late,case=lost,case=manual",
    timeoutS: 30,
  },
  // ADR D19 étape 5 : l'amorce enregistrée, le flash contre le blip (UER R 37).
  sync: {
    q: "worker=1,worker=0,cancel=5,ready=0",
    timeoutS: 40,
    check: checkSync,
  },
  // Un flux daté sur une autre horloge (webcam, visio sous Safari) : pris à
  // l'antenne puis quitté, l'antenne suit — et après un changement de chaîne.
  frozen: {
    q: "case=stream,case=video,case=canvas,case=stream&worker=0",
    timeoutS: 40,
  },
  // L'incrustation : relue aux pixels de la sortie, et la cadence avec elle.
  inset: { q: "worker=1,worker=0", timeoutS: 75 },
  // Les compositions : toute la sortie relue, les passages, le coût, la prise.
  composition: {
    q: "worker=1,worker=0",
    timeoutS: 100,
    check: checkComposition,
  },
  // Les inserts audio en temps réel : un AudioWorklet posé, déplacé, qui tombe.
  inserts: { q: "", timeoutS: 40 },
  // Quand un AudioWorkletNode cesse d'être appelé : `true`, `false`, débranché.
  worklet: { q: "", timeoutS: 30 },
  // Les transitions livrées, une à soi et un GLSL refusé, aux pixels.
  transition: { q: "worker=1,worker=0,worker=1&webgl1=1", timeoutS: 45 },
  // Le mélangeur page CACHÉE (Safari : la fenêtre réduite par le lanceur).
  hidden: { q: "worker=1,worker=0", timeoutS: 60 },
  // D'où vient le coût d'un dessin à deux images : chaque voie d'envoi au GPU.
  upload: { q: "thread=worker,thread=page", timeoutS: 90 },
  // Diagnostic D19 : l'encodeur H.264 garde-t-il le sous-noir (PLUGE) ?
  subblack: { q: "", timeoutS: 30 },
  // Diagnostic D19 : le contournement (un codeur neuf), sa description.
  subblackfix: { q: "", timeoutS: 60 },
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    safari: { type: "boolean", default: false },
    front: { type: "boolean", default: false },
    firefox: { type: "boolean", default: false },
    q: { type: "string" },
    times: { type: "string" },
    chrome: { type: "string" },
  },
});
const name = positionals[0] ?? "";
// Un banc dont la page n'est pas là (elle éprouve le code d'une application) n'est pas proposé.
for (const known of Object.keys(BENCHES))
  if (
    !["ts", "js"].some((ext) =>
      existsSync(new URL(`./${known}.page.${ext}`, import.meta.url)),
    )
  )
    delete BENCHES[known];
const bench = BENCHES[name];
if (bench === undefined) {
  console.error(
    `banc inconnu « ${name} » ; au choix : ${Object.keys(BENCHES).join(", ")}`,
  );
  process.exit(2);
}
const once = (values.q ?? bench.q).split(",");
/** `--times <n>` : la suite des variantes rejouée n fois (un banc ne se croit qu'identique d'un passage à l'autre). */
const times = Math.max(1, Number(values.times ?? 1) || 1);
const variants = Array.from({ length: times }, () => once).flat();
/** Le verdict de chaque variante qui en rend un (`ok`), pour le bilan. */
const verdicts = [];
const here = fileURLToPath(new URL(".", import.meta.url));
const cache = join(tmpdir(), "nodefony-mixer-bench");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── La machine ───────────────────────────────────────────────────────────
const [load1] = loadavg();
const cores = availableParallelism();
console.log(
  `charge : ${load1.toFixed(1)} sur 1 min, ${cores} cœurs` +
    (load1 > cores / 2 ? " — ⚠ machine chargée, chiffres suspects" : ""),
);

// ── Les vidéos de test ───────────────────────────────────────────────────
const VIDEOS = {
  "a.mp4": "testsrc2=size=1920x1080:rate=25:duration=20",
  "b.mp4": "testsrc2=size=1440x1080:rate=25:duration=20,hue=h=120,setsar=4/3",
};
mkdirSync(cache, { recursive: true });
for (const [file, graph] of Object.entries(VIDEOS)) {
  const path = join(cache, file);
  if (existsSync(path)) continue;
  console.log(`ffmpeg : ${file}`);
  execFileSync("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    graph,
    "-c:v",
    "libx264",
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-g",
    "50",
    "-b:v",
    "6M",
    path,
  ]);
}

// Banc « cued » : 6 s, le numéro d'image en 20 pavés (10 bits et leur
// complément, noir 16 / blanc 235), un son de 6 s (l'horloge du fichier).
const NUMBERED = join(cache, "numbered.mp4");
if (!existsSync(NUMBERED)) {
  console.log("ffmpeg : numbered.mp4");
  const b = "(floor(X/128)+5*floor(Y/90))";
  const bit = `if(lt(${b},10),mod(floor(N/pow(2,${b})),2),1-mod(floor(N/pow(2,${b}-10)),2))`;
  execFileSync("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    `nullsrc=s=640x360:r=25:d=6,geq=lum='16+219*${bit}':cb=128:cr=128`,
    "-f",
    "lavfi",
    "-i",
    "sine=f=440:r=48000:d=6",
    "-c:v",
    "libx264",
    "-bf",
    "2",
    "-g",
    "25",
    "-pix_fmt",
    "yuv420p",
    "-crf",
    "12",
    "-c:a",
    "aac",
    "-shortest",
    NUMBERED,
  ]);
}

// ── Les pages ────────────────────────────────────────────────────────────
const dist = join(cache, "dist");
await build({
  configFile: false,
  root: here,
  base: "./",
  logLevel: "warn",
  build: { outDir: dist, emptyOutDir: true, target: "es2022", minify: false },
  worker: { format: "es" },
});

// ── Le serveur (Range : Safari l'exige pour une <video>) ─────────────────
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mp4": "video/mp4",
};
const uploads = join(cache, "uploads");
mkdirSync(uploads, { recursive: true });
const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  // Une prise déposée par la page, que le lanceur relit (banc « bars »).
  if (req.method === "PUT" && url.pathname.startsWith("/upload/")) {
    const target = join(uploads, url.pathname.slice(8).replace(/[^\w.-]/g, ""));
    req
      .pipe(createWriteStream(target))
      .on("finish", () => res.writeHead(201).end());
    return;
  }
  const path = url.pathname.startsWith("/media/")
    ? join(cache, url.pathname.slice(7))
    : join(dist, url.pathname === "/" ? "index.html" : url.pathname);
  if (!path.startsWith(cache) || !existsSync(path)) {
    res.writeHead(404).end();
    return;
  }
  const size = statSync(path).size;
  const head = {
    "content-type": TYPES[extname(path)] ?? "application/octet-stream",
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  };
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (range === null) {
    res.writeHead(200, { ...head, "content-length": size });
    createReadStream(path).pipe(res);
    return;
  }
  const from = range[1] ? Number(range[1]) : 0;
  const to = range[2] ? Number(range[2]) : size - 1;
  res.writeHead(206, {
    ...head,
    "content-range": `bytes ${from}-${to}/${size}`,
    "content-length": to - from + 1,
  });
  createReadStream(path, { start: from, end: to }).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const origin = `http://127.0.0.1:${server.address().port}`;
/** Le délai d'une variante : celui du banc, plus sa durée (`s=`) s'il en a une. */
const limitS = (q) =>
  bench.timeoutS + Number(/(?:^|&)s=(\d+)/.exec(q)?.[1] ?? 0);
const pageUrl = (q, click) =>
  `${origin}/index.html?bench=${name}${q ? `&${q}` : ""}${click ? "&click=1" : ""}`;

/** Un passage qui n'a pas fini : où il en était, si la page le dit (`R.step`). */
const late = (state) =>
  `délai dépassé${state?.step ? ` (à l'étape « ${state.step} »)` : ""}`;

const show = (q, value) => {
  // Ce que le lanceur relit dans le fichier déposé compte dans le verdict.
  let checked;
  if (bench.check !== undefined)
    try {
      checked = bench.check(uploads, value);
    } catch (e) {
      checked = { ok: false, unreadable: e.message };
    }
  if (typeof value === "object" && value !== null && "ok" in value)
    verdicts.push([
      q,
      value.ok === true && checked?.ok !== false,
      "pageHidden" in value,
    ]);
  else if (typeof value === "string") verdicts.push([q, false]);
  // La page ne juge pas (la mire) : seule la relecture du fichier rend un verdict.
  else if (typeof checked?.ok === "boolean")
    verdicts.push([q, checked.ok, false]);
  // Les points à vérifier ne s'affichent pas : le lanceur les relit.
  const shown =
    typeof value === "object" && value !== null && "toCheck" in value
      ? { ...value, toCheck: undefined }
      : value;
  console.log(
    `\n▸ ${name} ${q || "(défaut)"}\n${JSON.stringify(shown, null, 1)}`,
  );
  if (checked !== undefined)
    console.log(
      `▸ ${name} ${q} — le fichier\n${JSON.stringify(checked, null, 1)}`,
    );
};

// ── Chrome (CDP) ─────────────────────────────────────────────────────────
async function chrome() {
  const bin =
    values.chrome ??
    process.env.NF_CHROME ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const profile = mkdtempSync(join(tmpdir(), "mixer-bench-"));
  const port = 9300 + Math.floor(Math.random() * 600);
  const proc = spawn(
    bin,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      "--window-size=1440,900",
      "--window-position=0,0",
      // Une fenêtre cachée ou au second plan ne doit pas ralentir la mesure :
      // Chrome y met en pause les vidéos muettes et freine les minuteurs.
      // Sauf pour un banc `real`, qui mesure justement ce freinage.
      ...(bench.real
        ? []
        : [
            "--disable-background-media-suspend",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling",
          ]),
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  try {
    let tabs = null;
    for (let i = 0; i < 40 && tabs === null; i++) {
      await wait(250);
      tabs = await fetch(`http://127.0.0.1:${port}/json`)
        .then((r) => r.json())
        .catch(() => null);
    }
    const ws = new WebSocket(
      tabs.find((t) => t.type === "page").webSocketDebuggerUrl,
    );
    await new Promise((resolve) => ws.addEventListener("open", resolve));
    let id = 0;
    const pending = new Map();
    let events = [];
    let traced = null;
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.method === "Tracing.dataCollected") events.push(...m.params.value);
      if (m.method === "Tracing.tracingComplete") traced?.();
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    });
    const cdp = (method, params = {}) =>
      new Promise((resolve) => {
        const i = ++id;
        pending.set(i, resolve);
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    const evaluate = async (expression) =>
      (
        await cdp("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        })
      ).result?.result?.value;
    const version = await cdp("Browser.getVersion");
    console.log(`navigateur : ${version.result?.product}`);
    for (const q of variants) {
      await cdp("Page.navigate", { url: pageUrl(q, false) });
      let state = null;
      const limit = limitS(q);
      const hideAt =
        bench.hide && !q.includes("nohide")
          ? (limit - bench.timeoutS) / 2
          : Infinity;
      let front = null;
      for (let i = 0; i < limit * 2; i++) {
        await wait(500);
        // À mi-parcours, un onglet devant : la page du banc passe « cachée ».
        if (front === null && i / 2 >= hideAt) {
          front = await cdp("Target.createTarget", { url: "about:blank" });
          console.log("onglet ouvert devant : la page du banc est cachée");
        }
        state = await evaluate("globalThis.R");
        if (state?.done) break;
      }
      const opened = front?.result?.targetId;
      if (opened !== undefined)
        await cdp("Target.closeTarget", { targetId: opened });
      if (!bench.threads) {
        show(q, state?.done ? (state.error ?? state.result) : late(state));
        continue;
      }
      // Le coût par fil, d'après une trace de 4 s.
      await wait(2000);
      events = [];
      await cdp("Tracing.start", {
        categories: "toplevel,blink,cc,gpu,viz,v8,devtools.timeline",
        transferMode: "ReportEvents",
      });
      await wait(4000);
      const done = new Promise((resolve) => (traced = resolve));
      await cdp("Tracing.end");
      await done;
      show(q, { ...state.result, ...threadShares(events, 4) });
    }
    ws.close();
  } finally {
    proc.kill();
    await wait(500);
    rmSync(profile, { recursive: true, force: true });
  }
}

/** Part de chaque fil (%), le temps propre des tranches de premier niveau. */
function threadShares(events, seconds) {
  const threads = new Map();
  const procs = new Map();
  const byThread = new Map();
  for (const e of events) {
    if (e.ph === "M" && e.name === "thread_name")
      threads.set(`${e.pid}:${e.tid}`, e.args.name);
    if (e.ph === "M" && e.name === "process_name")
      procs.set(e.pid, e.args.name);
    if (e.ph === "X" && e.dur) {
      const k = `${e.pid}:${e.tid}`;
      if (!byThread.has(k)) byThread.set(k, []);
      byThread.get(k).push(e);
    }
  }
  const busy = new Map();
  for (const [k, list] of byThread) {
    let end = -1;
    let total = 0;
    for (const e of list.toSorted((a, b) => a.ts - b.ts)) {
      if (e.ts < end) continue;
      total += e.dur;
      end = e.ts + e.dur;
    }
    busy.set(
      `${procs.get(Number(k.split(":")[0]))}/${threads.get(k)}`,
      (total / (seconds * 1e6)) * 100,
    );
  }
  const sum = (re) =>
    Math.round(
      [...busy].filter(([k]) => re.test(k)).reduce((s, [, v]) => s + v, 0) * 10,
    ) / 10;
  return {
    pagePct: sum(/Renderer\/CrRendererMain/),
    compositorPct: sum(/Renderer\/Compositor/),
    rasterPct: sum(/Renderer\/.*(Raster|ThreadPool)/),
    gpuPct: sum(/GPU Process\/CrGpuMain/),
    vizPct: sum(/GPU Process\/VizCompositor/),
  };
}

// ── Safari (WebDriver) ───────────────────────────────────────────────────
async function safari() {
  let port = 0;
  let driver = null;
  /** Délai de CHAQUE appel à safaridriver (ms) : sans lui, un pilote qui ne répond plus bloquait le lanceur sans fin (5 minutes le 2026-12-30). */
  const CALL_MS = 20_000;
  const call = async (method, path, body, ms = CALL_MS) => {
    const r = await fetch(`http://localhost:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    const j = await r.json();
    if (j.value?.error)
      throw new Error(`${j.value.error} : ${j.value.message}`);
    return j.value;
  };
  const stopDriver = () => {
    driver?.kill("SIGKILL");
    driver = null;
  };
  /** Un pilote neuf (le premier, ou après un pilote qui ne répond plus). */
  const startDriver = async () => {
    stopDriver();
    port = 4479 + Math.floor(Math.random() * 400);
    driver = spawn("safaridriver", ["-p", String(port)], { stdio: "ignore" });
    await wait(1500);
  };
  // Interrompu (Ctrl-C, `kill`) : le pilote rendu, puis la sortie — ce qui
  // tient le lanceur (un verrou, un `trap`) est libéré aussitôt.
  const interrupted = () => {
    stopDriver();
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  let session = null;
  /** `--front` : l'application qui était devant, à qui rendre la place. */
  let previous = null;
  const frontApp = () => {
    try {
      const asn = execFileSync("lsappinfo", ["front"]).toString().trim();
      const info = execFileSync("lsappinfo", [
        "info",
        "-only",
        "bundleid",
        asn,
      ]);
      return /="([^"]+)"/.exec(info.toString())?.[1] ?? null;
    } catch {
      return null;
    }
  };
  /** `--front` : Safari repasse devant (aucune autorisation requise pour `open`). */
  const toFront = () => {
    try {
      execFileSync("open", ["-a", "Safari"]);
    } catch {
      // Sans effet : le résultat dira la page cachée (`pageHidden`).
    }
  };
  const open = async () => {
    const s = await call("POST", "/session", {
      capabilities: { alwaysMatch: { browserName: "safari" } },
    });
    session = `/session/${s.sessionId}`;
    await call("POST", `${session}/window/rect`, {
      width: 1440,
      height: 900,
      x: 0,
      y: 0,
    }).catch(() => undefined);
    return s.capabilities;
  };
  const evaluate = (script) =>
    call("POST", `${session}/execute/sync`, { script, args: [] });
  const close = async () => {
    if (session !== null)
      await call("DELETE", session, undefined, 5000).catch(() => undefined);
    session = null;
  };
  try {
    if (values.front) previous = frontApp();
    await startDriver();
    let named = false;
    // Une session (une fenêtre) par variante : Safari garde la page quittée
    // en cache, ses vidéos et ses décodeurs avec, et la suivante cale.
    for (const q of variants) {
      try {
        const caps = await open();
        if (!named) console.log(`navigateur : Safari ${caps.browserVersion}`);
        named = true;
        await call("POST", `${session}/url`, { url: pageUrl(q, true) });
        for (
          let i = 0;
          i < 20 && !(await evaluate("return globalThis.R?.ready === true"));
          i++
        )
          await wait(250);
        const hiddenNow = () =>
          evaluate("return document.visibilityState === 'hidden'");
        if (values.front && (await hiddenNow())) {
          toFront();
          await wait(1000);
        }
        const go = Object.values(
          await call("POST", `${session}/element`, {
            using: "css selector",
            value: "#go",
          }),
        )[0];
        await call("POST", `${session}/element/${go}/click`, {});
        let state = null;
        let minimized = false;
        let fronted = 0;
        for (let i = 0; i < limitS(q) * 2; i++) {
          await wait(500);
          state = await evaluate("return globalThis.R");
          if (state?.done) break;
          // La page demande à être cachée : la fenêtre réduite.
          if (state?.hide === true && !minimized) {
            minimized = true;
            await call("POST", `${session}/window/minimize`, {});
            console.log("fenêtre réduite : la page du banc est cachée");
          }
          // `--front` : une autre application est repassée devant.
          if (values.front && !minimized && (await hiddenNow())) {
            fronted++;
            toFront();
          }
        }
        if (fronted > 0)
          console.log(`Safari recouvert, repassé devant ${fronted} fois`);
        if (!bench.threads) {
          show(q, state?.done ? (state.error ?? state.result) : late(state));
          continue;
        }
        // Le coût par processus, d'après `ps` : 5 relevés à 1 s.
        await wait(2500);
        const xs = [];
        for (let i = 0; i < 5; i++) {
          await wait(1000);
          const out = execFileSync("ps", ["-Ao", "pcpu,comm"])
            .toString()
            .split("\n");
          const cpu = (re) =>
            out
              .filter((l) => re.test(l))
              .reduce((s, l) => s + parseFloat(l), 0);
          xs.push([cpu(/WebKit\.WebContent/), cpu(/WebKit\.GPU/)]);
        }
        const avg = (k) =>
          Math.round((xs.reduce((s, x) => s + x[k], 0) / xs.length) * 10) / 10;
        show(q, {
          ...state.result,
          webContentPct: avg(0),
          webKitGpuPct: avg(1),
        });
      } catch (e) {
        show(q, `la page est tombée (${e.message})`);
        // Un appel sans réponse ou refusé : la session est rendue (5 s au
        // plus), et la variante suivante part d'un pilote neuf.
        await close();
        await startDriver();
      } finally {
        await close();
      }
    }
  } finally {
    await close();
    stopDriver();
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    if (previous !== null)
      try {
        execFileSync("open", ["-b", previous]);
      } catch {
        // L'application d'avant n'est plus là : rien à rendre.
      }
  }
}

// ── Firefox (WebDriver BiDi) ─────────────────────────────────────────────
async function firefox() {
  const port = 9600 + Math.floor(Math.random() * 90);
  const profile = mkdtempSync(join(tmpdir(), "nodefony-mixer-ff-"));
  writeFileSync(
    join(profile, "user.js"),
    [
      'user_pref("media.autoplay.default", 0);',
      'user_pref("browser.shell.checkDefaultBrowser", false);',
      'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
      'user_pref("browser.aboutwelcome.enabled", false);',
    ].join("\n"),
  );
  const proc = spawn(
    "/Applications/Firefox.app/Contents/MacOS/firefox",
    [
      "--remote-debugging-port",
      String(port),
      "--profile",
      profile,
      "--no-remote",
      "--new-instance",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  try {
    let ws = null;
    for (let i = 0; i < 60 && ws === null; i++) {
      await wait(500);
      ws = await new Promise((resolve) => {
        const w = new WebSocket(`ws://127.0.0.1:${port}/session`);
        w.addEventListener("open", () => resolve(w));
        w.addEventListener("error", () => resolve(null));
      });
    }
    if (ws === null) throw new Error("Firefox n'ouvre pas son port");
    let id = 0;
    const pending = new Map();
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    });
    const send = (method, params) =>
      new Promise((resolve) => {
        const i = ++id;
        pending.set(i, resolve);
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    const session = await send("session.new", { capabilities: {} });
    console.log(
      `navigateur : Firefox ${session.result?.capabilities?.browserVersion}`,
    );
    const tree = await send("browsingContext.getTree", {});
    const context = tree.result.contexts[0].context;
    for (const q of variants) {
      await send("browsingContext.navigate", {
        context,
        url: pageUrl(q, false),
        wait: "complete",
      });
      let state = null;
      for (let i = 0; i < limitS(q) * 2; i++) {
        await wait(500);
        const r = await send("script.evaluate", {
          expression: "JSON.stringify(globalThis.R ?? null)",
          target: { context },
          awaitPromise: false,
        });
        state = JSON.parse(r.result?.result?.value ?? "null");
        if (state?.done) break;
      }
      show(q, state?.done ? (state.error ?? state.result) : late(state));
    }
    ws.close();
  } finally {
    proc.kill();
    await wait(1000);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

try {
  await (values.safari ? safari() : values.firefox ? firefox() : chrome());
} finally {
  server.close();
}
if (verdicts.length > 0) {
  const red = verdicts.filter(([, ok]) => !ok);
  // La charge a pu monter en route : un bilan pris sous charge ne conclut rien.
  const [after] = loadavg();
  const loaded = Math.max(load1, after) > cores / 2;
  console.log(
    `\nbilan : ${verdicts.length - red.length} verts sur ${verdicts.length}` +
      (red.length > 0
        ? ` — rouges : ${red.map(([q, , hid]) => (hid ? `${q} (page cachée : non concluant)` : q)).join(" ; ")}`
        : "") +
      ` (charge ${load1.toFixed(1)} au départ, ${after.toFixed(1)} à la fin` +
      (loaded ? " — ⚠ sous charge : non concluant, à rejouer au calme)" : ")"),
  );
}
