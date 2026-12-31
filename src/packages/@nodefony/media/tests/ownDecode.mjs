// Qui tient la cadence d'une chaîne de télévision : la <video> du navigateur,
// ou un VideoDecoder à nous dans un Worker ? Les MÊMES octets, dans un vrai
// navigateur, page visible puis cachée (un autre onglet devant), réglages
// naturels (rien n'empêche le navigateur d'endormir la page cachée).
//
//   npx tsx frontend/src/tests/ownDecode.mjs <chrome|firefox> <extrait.mp4> <video|own> [no-preference|prefer-hardware|prefer-software] [s visible] [s caché]
//
// L'extrait : init.mp4 et les segments fMP4 d'un direct, bout à bout.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  patchedBytes,
  planEntry,
  splitNals,
} from "../src/format/index.ts";

const [browser, clip, mode, hw = "no-preference", vis = "12", hid = "12"] =
  process.argv.slice(2);
const HERE = import.meta.dirname;
const bytes = readFileSync(clip);
const name = basename(clip, ".mp4");
const packets = execFileSync(
  "ffprobe",
  [
    "-v",
    "quiet",
    "-select_streams",
    "v:0",
    "-show_entries",
    "packet=pts,dts,size,pos,flags",
    "-of",
    "csv=p=0",
    clip,
  ],
  { maxBuffer: 1e8 },
)
  .toString()
  .trim()
  .split("\n")
  .map((l) => l.split(","))
  .map(([pts, dts, size, pos, flags]) => [
    Number(pts),
    Number(dts),
    Number(pos),
    Number(size),
    flags.startsWith("K") ? 1 : 0,
  ]);
const at = bytes.indexOf("avcC");
const avcC = [...bytes.subarray(at + 4, at - 4 + bytes.readUInt32BE(at - 4))];
const codec =
  "avc1." +
  avcC
    .slice(1, 4)
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
// L'entrée en cours de flux, réparée comme le fait le serveur (planEntry) : la
// 1re image clé réparable après le raccord d'ouverture du direct.
const START4 = Uint8Array.of(0, 0, 0, 1);
const paramSets = () => {
  const out = [];
  let o = 5;
  for (const mask of [31, 255]) {
    const n = avcC[o++] & mask;
    for (let i = 0; i < n; i++) {
      const len = avcC[o] * 256 + avcC[o + 1];
      out.push(...START4, ...avcC.slice(o + 2, o + 2 + len));
      o += 2 + len;
    }
  }
  return Uint8Array.from(out);
};
const repair = (k) => {
  const head = paramSets();
  const parts = [head];
  const map = [[0, -1]];
  let len = head.length;
  for (const p of packets.slice(k, k + 60)) {
    const b = new Uint8Array(bytes.subarray(p[2], p[2] + p[3]));
    for (let o = 0; o < b.length;) {
      const n = bytes.readUInt32BE(p[2] + o);
      b.set(START4, o);
      o += 4 + n;
    }
    map.push([len, p[2]]);
    parts.push(b);
    len += b.length;
  }
  const es = new Uint8Array(Buffer.concat(parts));
  const plan = planEntry(splitNals(es));
  if (plan.verdict === false) return null;
  const real = (i) => {
    const [from, pos] = map.findLast((x) => x[0] <= i);
    return pos + i - from;
  };
  const writes = [];
  for (const p of plan.patches) {
    const changed = patchedBytes(p);
    if (changed === null) return null;
    for (const [i, v] of changed)
      writes.push([real(p.nal.byteOffset - es.byteOffset + i), v]);
  }
  for (const n of plan.drops)
    writes.push([real(n.byteOffset - es.byteOffset), 0x1e]);
  for (const [i, v] of writes) bytes[i] = v;
  return plan.patches.length + " réécrites, " + plan.drops.length + " retirées";
};
const keys = packets
  .map((p, i) => (p[4] === 1 ? i : -1))
  .filter((i) => i >= 0)
  .slice(2);
let start = keys[0];
let repaired = "aucune réparable";
for (const k of keys) {
  const r = repair(k);
  if (r === null) continue;
  start = k;
  repaired = r + " (image " + k + ", " + (keys.indexOf(k) + 1) + "e essayée)";
  break;
}
/** Combien d'images clés sont de vraies IDR (NAL de type 5) ? */
let idr = 0;
for (const p of packets.filter((q) => q[4] === 1))
  for (let o = p[2]; o < p[2] + p[3]; o += 4 + bytes.readUInt32BE(o))
    if ((bytes[o + 4] & 31) === 5) {
      idr++;
      break;
    }
const meta = JSON.stringify({ packets, avcC, codec, start });

const server = createServer((q, r) => {
  const f = q.url.slice(1);
  const type = f.endsWith(".html")
    ? "text/html"
    : f.endsWith(".js")
      ? "text/javascript"
      : "application/octet-stream";
  const body =
    f === name + ".json"
      ? meta
      : f === name + ".mp4"
        ? bytes
        : f === "ownDecode.html" || f === "ownDecode.worker.js"
          ? readFileSync(join(HERE, f))
          : null;
  r.writeHead(body === null ? 404 : 200, { "content-type": type });
  r.end(body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const page = "http://127.0.0.1:" + server.address().port + "/ownDecode.html";

const dir = mkdtempSync(join(tmpdir(), "nodefony-own-"));
const port = 9800 + Math.floor(Math.random() * 100);
const fire = browser === "firefox";
if (fire)
  writeFileSync(
    join(dir, "user.js"),
    [
      '"media.autoplay.default", 0',
      '"browser.shell.checkDefaultBrowser", false',
      '"datareporting.policy.dataSubmissionEnabled", false',
      '"browser.aboutwelcome.enabled", false',
    ]
      .map((x) => "user_pref(" + x + ");")
      .join("\n"),
  );
const child = fire
  ? spawn(
      "/Applications/Firefox.app/Contents/MacOS/firefox",
      [
        "--remote-debugging-port",
        String(port),
        "--profile",
        dir,
        "--no-remote",
        "--new-instance",
        "about:blank",
      ],
      { stdio: "ignore" },
    )
  : spawn(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      [
        "--remote-debugging-port=" + port,
        "--user-data-dir=" + dir,
        "--no-first-run",
        "--no-default-browser-check",
        "--autoplay-policy=no-user-gesture-required",
        "about:blank",
      ],
      { stdio: "ignore" },
    );

/** Le processeur de tout ce que ce navigateur a lancé (% d'un cœur). */
const cpu = async (n) => {
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const rows = execFileSync("ps", ["-Ao", "pid=,ppid=,pcpu=,comm="])
      .toString()
      .trim()
      .split("\n")
      .map((l) => l.trim().split(/\s+/));
    const mine = new Set([String(child.pid)]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [p, pp] of rows)
        if (mine.has(pp) && !mine.has(p)) grew = mine.add(p) && true;
    }
    for (const [p, , c, ...cmd] of rows)
      if (mine.has(p) || cmd.join(" ").includes("VTDecoderXPC"))
        sum += Number(c.replace(",", "."));
    await wait(1000);
  }
  return Math.round(sum / n);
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
const retry = async (fn) => {
  for (let i = 0; ; i++)
    try {
      return await fn();
    } catch (e) {
      if (i > 60) throw e;
      await wait(400);
    }
};

const line = (what, s, load) => {
  const secs = s.seconds.map((x) => x ?? { n: 0, worst: 1000 });
  const n = secs.reduce((a, x) => a + x.n, 0);
  return (
    what +
    " : " +
    (n / Math.max(1, secs.length)).toFixed(1) +
    " images/s, pire trou " +
    Math.round(Math.max(0, ...secs.map((x) => x.worst))) +
    " ms, sautées " +
    s.skipped +
    ", processeur " +
    load +
    " %\n    par seconde " +
    secs.map((x) => x.n).join(" ")
  );
};
try {
  let ev, hide;
  if (fire) {
    const cmd = await retry(() =>
      connect("ws://127.0.0.1:" + port + "/session"),
    );
    await cmd("session.new", { capabilities: { alwaysMatch: {} } });
    const context = (await cmd("browsingContext.getTree")).result.contexts[0]
      .context;
    await cmd("browsingContext.navigate", {
      context,
      url: page,
      wait: "complete",
    });
    await cmd("browsingContext.activate", { context });
    ev = async (x) => {
      const r = await cmd("script.evaluate", {
        expression: "(async()=>JSON.stringify((await (" + x + ")) ?? null))()",
        target: { context },
        awaitPromise: true,
        userActivation: true,
      });
      if (r.result?.type !== "success")
        throw new Error(r.result?.exceptionDetails?.text ?? JSON.stringify(r));
      return JSON.parse(r.result.result.value);
    };
    hide = () => cmd("browsingContext.create", { type: "tab" });
  } else {
    const v = await retry(async () =>
      (await fetch("http://127.0.0.1:" + port + "/json/version")).json(),
    );
    const cmd = await connect(v.webSocketDebuggerUrl);
    const { targetId } = (await cmd("Target.createTarget", { url: page }))
      .result;
    const { sessionId } = (
      await cmd("Target.attachToTarget", { targetId, flatten: true })
    ).result;
    await wait(1500);
    ev = async (x) => {
      const r = await cmd(
        "Runtime.evaluate",
        {
          expression:
            "(async()=>JSON.stringify((await (" + x + ")) ?? null))()",
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        },
        sessionId,
      );
      if (r.result?.exceptionDetails)
        throw new Error(
          r.result.exceptionDetails.exception?.description ?? "exception",
        );
      return JSON.parse(r.result.result.value);
    };
    hide = () => cmd("Target.createTarget", { url: "about:blank" });
  }
  console.log(
    "== " +
      browser +
      " · " +
      name +
      " · " +
      mode +
      (mode === "own" ? " · " + hw : "") +
      " | " +
      codec +
      ", " +
      idr +
      " IDR sur " +
      packets.filter((p) => p[4] === 1).length +
      " images clés ; entrée : " +
      repaired,
  );
  await Promise.race([
    ev(
      "start(" +
        JSON.stringify(name) +
        "," +
        JSON.stringify(mode) +
        "," +
        JSON.stringify(hw) +
        ")",
    ),
    wait(8000),
  ]);
  // Une fenêtre recouverte est une page cachée : devant, pour la mesure « visible ».
  spawn("open", ["-a", fire ? "Firefox" : "Google Chrome"]);
  await wait(3000);
  await ev("reset()");
  const hidden0 = await ev("document.hidden");
  const l1 = await cpu(Number(vis));
  const a = await ev("read()");
  console.log(
    "  " + line("visible" + (hidden0 ? " (EN FAIT CACHÉE)" : ""), a, l1),
  );
  if (Number(hid) > 0) {
    await hide();
    await wait(1000);
    await ev("reset()");
    const l2 = await cpu(Number(hid));
    const b = await ev("read()");
    console.log(
      "  " +
        line((await ev("document.hidden")) ? "cachée " : "(PAS CACHÉE)", b, l2),
    );
  }
  console.log(
    "  image " +
      a.size +
      " " +
      a.format +
      (mode === "own"
        ? ", décodeur accepté : " + (await ev("window.support"))
        : "") +
      ", erreurs " +
      a.errors.length +
      (a.errors.length > 0 ? " — " + a.errors.slice(0, 3).join(" ; ") : "") +
      ((await ev("window.videoError ?? ''"))
        ? " | <video> : " + (await ev("window.videoError"))
        : ""),
  );
} catch (e) {
  console.log("  ÉCHEC : " + e.message);
} finally {
  child.kill();
  server.close();
  await wait(1500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
process.exit(0);
