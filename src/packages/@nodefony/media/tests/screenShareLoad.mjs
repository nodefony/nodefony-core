/**
 * Le partage d'un ÉCRAN ENTIER dans Chrome, au calme puis sous charge
 * volontaire : délai d'ouverture, images par seconde, refus. Page nue, sans la
 * lib : ce que le navigateur et le système savent faire.
 *
 *   node frontend/src/tests/screenShareLoad.mjs [--source "Screen 1" --source "Screen 2"]
 *
 * Un Chrome neuf par source, en anglais pour que les écrans aient un nom
 * connu ; le choix est fait par le drapeau d'essai de Chrome. macOS doit avoir
 * autorisé Chrome à enregistrer l'écran. La charge : des encodages `ffmpeg`
 * lancés et arrêtés ici.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { source: { type: "string", multiple: true } },
});
const SOURCES = values.source ?? ["Screen 1", "Screen 2"];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8" }).stdout;
const speed = () =>
  /CPU_Speed_Limit\s*=\s*(\d+)/u.exec(read("pmset", ["-g", "therm"]))?.[1];

const server = createServer((_, res) => {
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>banc-partage</title>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${String(server.address().port)}/`;

const chrome = async (source, port) => {
  const dir = mkdtempSync(join(tmpdir(), "nodefony-partage-"));
  execFileSync("open", [
    "-na",
    "Google Chrome",
    "--args",
    `--user-data-dir=${dir}`,
    `--remote-debugging-port=${String(port)}`,
    "--no-first-run",
    "--no-default-browser-check",
    `--auto-select-desktop-capture-source=${source}`,
    url,
    "-AppleLanguages",
    "(en-US)",
  ]);
  const close = () => {
    spawnSync("pkill", ["-f", dir]);
    spawnSync("sleep", ["1.5"]);
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    let tab;
    for (let i = 0; i < 80 && tab === undefined; i++) {
      await wait(250);
      tab = await fetch(`http://127.0.0.1:${String(port)}/json`)
        .then((r) => r.json())
        .then((l) => l.find((x) => x.url === url))
        .catch(() => undefined);
    }
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    let id = 0;
    const asked = new Map();
    ws.addEventListener("message", ({ data }) => {
      const m = JSON.parse(data);
      asked.get(m.id)?.(m.result?.result?.value ?? JSON.stringify(m));
    });
    const share = (constraints) =>
      new Promise((resolve) => {
        asked.set(++id, resolve);
        const expression = `(async () => {
          const t = performance.now();
          const at = () => Math.round(performance.now() - t) + " ms";
          try {
            const s = await Promise.race([
              navigator.mediaDevices.getDisplayMedia(${constraints}),
              new Promise((_, no) => setTimeout(() => no(new Error("aucune réponse")), 40000)),
            ]);
            const opened = at();
            const v = Object.assign(document.createElement("video"), { muted: true, srcObject: s });
            void v.play();
            let n = 0;
            const count = () => { n++; v.requestVideoFrameCallback(count); };
            v.requestVideoFrameCallback(count);
            // Un écran immobile n'envoie rien : la page bouge.
            const blink = setInterval(() => { document.body.style.background = "hsl(" + (performance.now() % 360) + " 80% 50%)"; }, 16);
            await new Promise((r) => setTimeout(r, 3000));
            clearInterval(blink);
            const { width, height, displaySurface } = s.getVideoTracks()[0].getSettings();
            for (const x of s.getTracks()) x.stop();
            return opened + ", " + (n / 3).toFixed(1) + " i/s, " + width + "×" + height + " " + displaySurface;
          } catch (e) { return at() + " : REFUS " + e.name + " " + e.message; }
        })()`;
        ws.send(
          JSON.stringify({
            id,
            method: "Runtime.evaluate",
            params: {
              expression,
              awaitPromise: true,
              returnByValue: true,
              userGesture: true,
            },
          }),
        );
      });
    await wait(2000);
    return { source, share, close };
  } catch (e) {
    close();
    throw e;
  }
};

const busy = [];
const encode = (rate, ...codec) => {
  for (let i = 0; i < 3; i++)
    busy.push(
      spawn(
        "ffmpeg",
        [
          "-v",
          "error",
          "-nostdin",
          "-f",
          "lavfi",
          "-i",
          `testsrc2=s=3840x2160:r=${String(rate)}`,
          ...codec,
          "-f",
          "null",
          "-",
        ],
        { stdio: "ignore" },
      ),
    );
};
const calm = () => {
  for (const p of busy.splice(0)) p.kill("SIGKILL");
};
const NATIVE = "{ video: true }";
const HD =
  "{ video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 25, max: 25 } } }";
const LOADS = [
  ["calme", () => undefined],
  ["processeur", () => encode(60, "-c:v", "libx264")],
  ["encodeur vidéo", () => encode(30, "-c:v", "h264_videotoolbox")],
];

const pages = [];
try {
  for (const [i, source] of SOURCES.entries())
    pages.push(await chrome(source, 9951 + i));
  for (const [name, start] of LOADS) {
    // Les charges s'ajoutent.
    start();
    if (busy.length > 0) await wait(12_000);
    for (const [ask, constraints] of [
      // Croisées : la machine chauffe, la dernière demande serait défavorisée.
      ["1080p25", HD],
      ["taille native", NATIVE],
      ["taille native", NATIVE],
      ["1080p25", HD],
    ]) {
      for (const p of pages)
        console.log(
          [
            name,
            p.source,
            ask,
            await p.share(constraints),
            `vitesse ${String(speed())} %`,
          ].join(" | "),
        );
    }
  }
} finally {
  calm();
  for (const p of pages) p.close();
  server.close();
}
process.exit(0);
