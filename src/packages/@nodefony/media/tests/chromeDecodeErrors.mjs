// Les octets que Chrome refuse de décoder : ouvre deux directs en boucle (page
// rechargée à chaque fois), garde les 60 derniers envois au décodeur, et les
// écrit dans un dossier dès que la <video> lève une erreur. La page porte un
// `<nodefony-player>` et un bouton par direct.
//
//   NF_PAGE=<adresse> NF_OUT=<dossier> [NF_FOR=<secondes, 440>] node frontend/src/tests/chromeDecodeErrors.mjs <sélecteur A> <sélecteur B>
//
// Les sélecteurs CSS désignent les deux boutons, par exemple "button[data-id='1']".
//
// Rendu : <dossier>/err…/index.json (erreurs ; envois : piste, instant, décalage,
// taille) et NNN-v1.mp4, NNN-a2.mp4… Recoller une piste : `cat *-v1.mp4 > v1.mp4`,
// puis chercher l'image par sa taille (celle du message d'erreur) avec
// `ffprobe -show_entries packet=pts_time,dts_time,size,flags`.
// Mesuré : 2 refus en 40 ouvertures d'une HD entrelacée ; prévoir 8 minutes.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const [other, service] = process.argv.slice(2);
const PAGE = process.env.NF_PAGE;
if (!service || !process.env.NF_OUT || !PAGE)
  throw new Error(
    "usage : NF_PAGE=<adresse> NF_OUT=<dossier> node chromeDecodeErrors.mjs <sélecteur A> <sélecteur B>",
  );
const dir = mkdtempSync(join(tmpdir(), "nodefony-live-"));
const port = 9900 + Math.floor(Math.random() * 90);
const CHROME = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    "--remote-debugging-port=" + port,
    "--user-data-dir=" + dir,
    "--no-first-run",
    "--no-default-browser-check",
    "--mute-audio",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--ignore-certificate-errors",
    "--autoplay-policy=no-user-gesture-required",
    "about:blank",
  ],
];
const child = spawn(...CHROME, { stdio: "ignore" });

const retry = async (fn) => {
  for (let i = 0; ; i++)
    try {
      return await fn();
    } catch (e) {
      if (i > 60) throw e;
      await wait(400);
    }
};
const connect = async (url) => {
  const ws = new WebSocket(url);
  await new Promise((r, j) => {
    ws.addEventListener("open", r);
    ws.addEventListener("error", () => j(new Error("pas de liaison")));
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  });
  return (method, params = {}, sessionId) =>
    new Promise((r) => {
      pending.set(++id, r);
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
};
/** Rend de quoi évaluer dans la page. */
const openPage = async () => {
  const v = await retry(async () =>
    (await fetch("http://127.0.0.1:" + port + "/json/version")).json(),
  );
  const cmd = await connect(v.webSocketDebuggerUrl);
  const { targetId } = (await cmd("Target.createTarget", { url: PAGE })).result;
  const { sessionId } = (
    await cmd("Target.attachToTarget", { targetId, flatten: true })
  ).result;
  await cmd("Page.enable", {}, sessionId);
  await cmd(
    "Page.addScriptToEvaluateOnNewDocument",
    {
      source:
        '(() => { const L = window.__cap = { buf: [], errs: [], n: 0, moves: 0 };\n const ap = SourceBuffer.prototype.appendBuffer; const add = MediaSource.prototype.addSourceBuffer; let id = 0;\n MediaSource.prototype.addSourceBuffer = function (t) { const s = add.call(this, t); s.__id = ++id + " " + t; return s; };\n SourceBuffer.prototype.appendBuffer = function (d) { const u = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice(); L.buf.push({ k: this.__id, t: performance.now(), off: this.timestampOffset, u }); if (L.buf.length > 60) { const i = L.buf.findIndex((b) => b.u.length > 3000); L.buf.splice(i < 0 ? 0 : i, 1); } return ap.call(this, d); };\n const seen = new WeakSet(); setInterval(() => { const v = document.querySelector("nodefony-player")?.video; if (v && !seen.has(v)) { seen.add(v); v.muted = true; v.addEventListener("seeking", () => { if (v.played.length > 0) L.moves++; }); v.addEventListener("error", () => { if (L.errs.length === 0) L.kept = L.buf.slice(); L.errs.push(Math.round(performance.now()) + " t" + v.currentTime.toFixed(3) + " " + (v.error?.message ?? "?")); }); } }, 20); })();',
    },
    sessionId,
  );
  return {
    ev: async (body) => {
      const r = await cmd(
        "Runtime.evaluate",
        {
          expression: "JSON.stringify((() => {" + body + "})() ?? null)",
          returnByValue: true,
          userGesture: true,
        },
        sessionId,
      );
      if (r.result?.exceptionDetails)
        throw new Error(r.result.exceptionDetails.exception?.description);
      return JSON.parse(r.result.result.value);
    },
  };
};
let page;
try {
  page = await openPage();
  const sel = service;
  // À froid, la première page peut rester blanche : rechargée une fois.
  await wait(3000);
  await page.ev("setTimeout(() => location.reload(), 0)");
  await wait(3000);
  await retry(async () => {
    if (
      !(await page.ev(
        "return document.querySelector(" + JSON.stringify(sel) + ") !== null",
      ))
    )
      throw new Error("bouton absent de la page");
  });
  spawn("open", ["-a", "Google Chrome"]);
  await wait(1500);
  await page.ev("document.querySelector(" + JSON.stringify(sel) + ").click()");
  await wait(5000);
  const end = Date.now() + Number(process.env.NF_FOR ?? "440") * 1000;
  let opens = 0,
    moves = 0,
    bad = 0;
  while (Date.now() < end && bad < 4) {
    const n = opens % 2 ? "B" : "A";
    const c = JSON.stringify(opens % 2 ? service : other);
    opens++;
    await page.ev("setTimeout(() => location.reload(), 0)");
    await wait(1200);
    await retry(async () => {
      if (!(await page.ev("return document.querySelector(" + c + ") !== null")))
        throw new Error("absente");
    });
    await page.ev("document.querySelector(" + c + ").click()");
    await wait(opens % 3 ? 7000 : 14000);
    moves += await page.ev("return window.__cap.moves");
    const e = await page.ev("return window.__cap.errs");
    if (e.length > 0) {
      bad++;
      const d = process.env.NF_OUT + "/err" + Date.now() + "-" + n;
      mkdirSync(d, { recursive: true });
      console.log(
        "ERREUR ouverture " + opens + " direct " + n + " " + JSON.stringify(e),
      );
      const k = await page.ev(
        "return window.__cap.kept.map((b) => [b.k, b.t, b.off, b.u.length])",
      );
      writeFileSync(d + "/index.json", JSON.stringify({ e, k }, null, 1));
      for (let i = 0; i < k.length; i++) {
        const b = await page.ev(
          "const u = window.__cap.kept[" +
            i +
            "].u; let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s)",
        );
        writeFileSync(
          d +
            "/" +
            String(i).padStart(3, "0") +
            "-" +
            (k[i][0].includes("video") ? "v" : "a") +
            k[i][0].split(" ")[0] +
            ".mp4",
          Buffer.from(b, "base64"),
        );
      }
    }
  }
  console.log(
    "ouvertures " + opens + ", déplacements " + moves + ", erreurs " + bad,
  );
} catch (e) {
  console.log("ÉCHEC : " + e.message);
} finally {
  child.kill();
  await wait(1500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
process.exit(0);
