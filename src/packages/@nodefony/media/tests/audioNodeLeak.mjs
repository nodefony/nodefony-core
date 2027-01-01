// Un nœud micro retiré du graphe est-il rendu par le navigateur ? Page NUE, sans
// la lib : le compteur `AudioHandlers` de Chrome avant et après dix branchements,
// dans chaque ordre (arrêter puis débrancher, l'inverse, jamais branché), avec
// un gain pour témoin. Dit si une fuite est à nous ou au navigateur.
//
//   node frontend/src/tests/audioNodeLeak.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const TIMES = 10;
const server = createServer((_, res) => {
  res.setHeader("content-type", "text/html");
  res.end("<title>micro</title>");
}).listen(0);
await new Promise((r) => server.once("listening", r));
const web = server.address().port;
const dir = mkdtempSync(join(tmpdir(), "audio-leak-"));
const port = 9800 + Math.floor(Math.random() * 90);
const chrome = spawn(
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    "--headless=new",
    "--remote-debugging-port=" + port,
    "--user-data-dir=" + dir,
    "--no-first-run",
    "--mute-audio",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--disable-features=AudioServiceSandbox",
    "--autoplay-policy=no-user-gesture-required",
    "http://localhost:" + web,
  ],
  { stdio: "ignore" },
);
try {
  let target;
  for (let i = 0; i < 50 && target === undefined; i++) {
    await wait(400);
    target = await fetch("http://127.0.0.1:" + port + "/json")
      .then((r) => r.json())
      .then((l) =>
        l.find((x) => x.type === "page" && x.url.includes("localhost")),
      )
      .catch(() => undefined);
  }
  if (target === undefined) throw new Error("Chrome ne répond pas");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0;
  const waiting = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    waiting.get(m.id)?.(m.result ?? m.error);
    waiting.delete(m.id);
  });
  const cdp = (method, params = {}) =>
    new Promise((r) => {
      waiting.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const page = async (code) => {
    const r = await cdp("Runtime.evaluate", {
      expression: "(async () => {" + code + "})()",
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails)
      throw new Error(
        r.exceptionDetails.exception?.description ?? "erreur de page",
      );
  };
  const count = async () => {
    for (let i = 0; i < 3; i++) {
      await cdp("HeapProfiler.collectGarbage");
      await wait(300);
    }
    const { metrics } = await cdp("Performance.getMetrics");
    return metrics.find((m) => m.name === "AudioHandlers").value;
  };
  await wait(1500); // la page finit de s'ouvrir : avant, son contexte serait jeté
  await cdp("Performance.enable");
  await cdp("HeapProfiler.enable");
  await page(
    "window.ctx = new AudioContext(); window.g = ctx.createGain(); g.connect(ctx.destination); await ctx.resume();",
  );
  const open =
    "const s = await navigator.mediaDevices.getUserMedia({ audio: true }); ";
  const node = open + "const n = ctx.createMediaStreamSource(s); ";
  const pause = "await new Promise((r) => setTimeout(r, 150)); ";
  const stop = "s.getTracks().forEach((t) => t.stop()); ";
  const cases = {
    "arrêté puis débranché":
      node + "n.connect(g); " + pause + stop + "n.disconnect();",
    "débranché puis arrêté":
      node + "n.connect(g); " + pause + "n.disconnect(); " + pause + stop,
    "jamais branché": node + pause + stop,
    "micro sans nœud": open + pause + stop,
    "témoin (gain)":
      "const n = ctx.createGain(); n.connect(g); " + pause + "n.disconnect();",
  };
  for (const [name, code] of Object.entries(cases)) {
    const before = await count();
    for (let i = 0; i < TIMES; i++) await page(code);
    console.log(name.padEnd(24), before, "→", await count());
  }
  await wait(3000);
  console.log("3 s plus tard".padEnd(24), await count());
  ws.close();
} finally {
  chrome.kill();
  server.close();
  await wait(800);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
