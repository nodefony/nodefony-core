// L'arrivée sur un direct diffusé, jugée dans un vrai Chrome : le relais, le
// lecteur et hls.js réels lisent un direct refait depuis des segments TS gardés
// (GOP ouvert, plusieurs images clés par segment). Chaque ouverture vise un
// autre instant, le même d'un passage à l'autre : deux versions de la lib se
// comparent (`NF_MEDIA=<dossier d'une autre copie de client/media>`).
//
//   node frontend/src/tests/liveEntry.mjs <dossier de .ts> [ouvertures, 36] [segments réunis, 3]
//
// `NF_SEEKS=1` : au lieu d'ouvrir, se déplace vers chaque image clé DÉJÀ en
// tampon, que le serveur n'a pas réparée, et mesure la reprise.
// Rendu : une ligne par ouverture en défaut, puis le bilan (refus de décodage,
// relances du lecteur, première image, retard sur le direct).
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { rolldown } from "rolldown";

const [corpus, count = "36", joined = "3"] = process.argv.slice(2);
if (corpus === undefined) throw new Error("usage : liveEntry.mjs <dossier>");
const media = resolve(
  process.env.NF_MEDIA ??
    fileURLToPath(new URL("../src", import.meta.url)),
);
const work = mkdtempSync(join(tmpdir(), "nodefony-entry-"));
const bundle = async (input, options) => {
  const b = await rolldown({ input, logLevel: "silent" });
  const { output } = await b.generate({ codeSplitting: false, ...options });
  await b.close();
  return output[0].code;
};
const page = await bundle(join(media, "web/player/index.ts"), {
  format: "iife",
  name: "player",
});
const serverFile = join(work, "server.mjs");
const { writeFileSync } = await import("node:fs");
writeFileSync(
  serverFile,
  await bundle(join(media, "server/index.ts"), { format: "esm" }),
);
const { createHlsLiveRelay } = await import(pathToFileURL(serverFile).href);

// Le direct : des segments de `joined` fichiers bout à bout, une fenêtre de 6
// qui avance à l'heure. `first` et `age` fixent ce que vise une ouverture.
const JOIN = Number(joined);
const files = readdirSync(corpus)
  .filter((f) => f.endsWith(".ts"))
  .toSorted();
/** Le premier instant (s) de chaque fichier : la liste écrit des durées vraies. */
const starts = await Promise.all(
  files.map(async (f) => {
    const { stdout } = await promisify(execFile)("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=start_time",
      "-of",
      "csv=p=0",
      join(corpus, f),
    ]);
    return Number.parseFloat(stdout);
  }),
);
const lasts = (i, offset) => {
  const from = starts[i * JOIN + offset];
  const to = starts[(i + 1) * JOIN + offset];
  return to > from ? to - from : JOIN;
};
const WINDOW = 6;
const lives = new Map();
const source = ({ first, offset, t0 }) => ({
  playlist: "live.m3u8",
  read(name) {
    if (name === "live.m3u8") {
      const at = first + Math.floor((Date.now() - t0) / (JOIN * 1000));
      const lines = [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        "#EXT-X-TARGETDURATION:" + (JOIN + 1),
        "#EXT-X-MEDIA-SEQUENCE:" + at,
      ];
      for (let i = at; i < at + WINDOW; i++)
        lines.push(
          "#EXTINF:" + lasts(i, offset).toFixed(3) + ",",
          "s" + i + ".ts",
        );
      return Promise.resolve(new TextEncoder().encode(lines.join("\n") + "\n"));
    }
    const i = Number(/^s(\d+)\.ts$/.exec(name)?.[1] ?? Number.NaN);
    const parts = files.slice(i * JOIN + offset, (i + 1) * JOIN + offset);
    if (parts.length < JOIN) return Promise.resolve(null);
    return Promise.resolve(
      new Uint8Array(
        Buffer.concat(parts.map((f) => readFileSync(join(corpus, f)))),
      ),
    );
  },
});
const relay = createHlsLiveRelay({
  open: (id) => Promise.resolve(lives.get(id) ?? null),
});
const server = http.createServer((q, s) => {
  const url = new URL(q.url, "http://127.0.0.1");
  if (url.pathname === "/page.js") {
    s.setHeader("content-type", "text/javascript");
    s.end(page);
    return;
  }
  const m = /^\/live\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  if (m === null) {
    s.setHeader("content-type", "text/html");
    s.end("<!doctype html><body><script src=/page.js></script>");
    return;
  }
  void relay
    .respond(m[1], m[2], Object.fromEntries(url.searchParams))
    .then((r) => {
      s.writeHead(r.status, r.headers);
      s.end(r.body);
      return undefined;
    });
});
await new Promise((r) => {
  server.listen(0, "127.0.0.1", r);
});
const origin = "http://127.0.0.1:" + server.address().port;

const profile = join(work, "chrome");
const chrome = spawn(
  process.env.NF_CHROME ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    "--headless=new",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
/** Dans la page : une ouverture, ou un déplacement en tampon par image clé. */
const run = async (o) => {
  const { document } = globalThis;
  const v = document.createElement("video");
  v.muted = true;
  document.body.replaceChildren(v);
  const errs = [];
  let retries = 0;
  let recoveries = 0;
  v.addEventListener("error", () => errs.push(v.error?.message ?? "?"));
  const p = globalThis.player.createPlayer(v, {
    source: { url: o.url, live: true, entry: true },
    engine: "hlsjs",
    hlsConfig: { liveSyncDuration: o.sync },
    attach: [],
    hlsAttach: (h) => {
      const r = h.recoverMediaError.bind(h);
      h.recoverMediaError = () => {
        recoveries++;
        r();
      };
    },
  });
  p.on?.("retry", () => retries++);
  const rest = (ms) =>
    new Promise((r) => {
      setTimeout(r, ms);
    });
  const until = async (ok, ms) => {
    const t = performance.now();
    while (performance.now() - t < ms) {
      if (ok()) return Math.round(performance.now() - t);
      await rest(20);
    }
    return null;
  };
  void p.play();
  const image = await until(() => p.state.firstFrameMs !== null, 8000);
  await rest(o.hold);
  const out = {
    first: image === null ? null : p.state.firstFrameMs,
    latency: p.state.latency,
    refused: errs.length,
    detail: errs[0] ?? null,
    retries,
    recoveries,
    paused: v.paused,
    seeks: [],
  };
  for (let k = 0; k < o.seeks; k++) {
    const b = v.buffered;
    if (b.length === 0) break;
    const from = b.start(0);
    const t = from + ((b.end(b.length - 1) - from) * (k + 0.5)) / o.seeks;
    const before = errs.length;
    p.seek(t);
    await rest(60);
    const ms = await until(
      () => !v.seeking && !v.paused && v.readyState >= 3 && v.error === null,
      6000,
    );
    await rest(400);
    out.seeks.push({ refused: errs.length > before, ms, paused: v.paused });
  }
  p.destroy();
  return out;
};
try {
  const wsUrl = await new Promise((r, j) => {
    let text = "";
    chrome.stderr.on("data", (d) => {
      text += String(d);
      const m = /ws:\/\/\S+/.exec(text);
      if (m !== null) r(m[0]);
    });
    chrome.on("exit", () => j(new Error("Chrome s'est arrêté")));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => {
    ws.addEventListener("open", r, { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  });
  const cmd = (method, params = {}, sessionId) =>
    new Promise((r) => {
      pending.set(++id, r);
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const { targetId } = (await cmd("Target.createTarget", { url: origin }))
    .result;
  const { sessionId } = (
    await cmd("Target.attachToTarget", { targetId, flatten: true })
  ).result;
  await wait(1000);
  const seeks = process.env.NF_SEEKS === "1";
  const all = [];
  const last = Math.floor(files.length / JOIN) - WINDOW - 4;
  for (let n = 0; n < Number(count); n++) {
    const live = { first: n % last, offset: n % JOIN, t0: Date.now() };
    lives.set("n" + n, source(live));
    // L'instant visé se promène dans le segment, sans hasard.
    const sync = JOIN * (1.5 + ((n * 7) % 20) / 20);
    const r = await cmd(
      "Runtime.evaluate",
      {
        expression:
          "(" +
          String(run) +
          ")(" +
          JSON.stringify({
            url: origin + "/live/n" + n + "/index.m3u8",
            sync,
            hold: seeks ? 1500 : 1200,
            seeks: seeks ? 8 : 0,
          }) +
          ")",
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId,
    );
    const v = r.result?.result?.value;
    if (v === undefined) throw new Error(JSON.stringify(r));
    relay.forget("n" + n);
    all.push(v);
    if (v.refused > 0 || v.retries > 0 || v.first === null || v.paused)
      console.log(
        "ouverture " + n + " " + JSON.stringify({ ...v, seeks: undefined }),
      );
  }
  const mid = (list) => {
    const s = list.filter((x) => x !== null).toSorted((a, b) => a - b);
    return s.length === 0
      ? "—"
      : s[Math.floor(s.length / 2)].toFixed(2) +
          " (max " +
          s.at(-1).toFixed(2) +
          ")";
  };
  const sum = (f) => all.reduce((a, x) => a + Number(f(x)), 0);
  console.log(
    [
      all.length + " ouvertures",
      sum((x) => x.refused > 0) + " avec refus de décodage",
      sum((x) => x.retries) + " relances du lecteur",
      sum((x) => x.recoveries) + " reprises",
      sum((x) => x.first === null) + " sans image",
      "1re image ms " + mid(all.map((x) => x.first)),
      "retard s " + mid(all.map((x) => x.latency)),
    ].join(" · "),
  );
  const moves = all.flatMap((x) => x.seeks);
  if (moves.length > 0)
    console.log(
      [
        moves.length + " déplacements en tampon",
        moves.filter((x) => x.refused).length + " refusés",
        moves.filter((x) => x.ms === null).length + " jamais repartis",
        "reprise ms : sans refus " +
          mid(moves.filter((x) => !x.refused).map((x) => x.ms)) +
          ", après refus " +
          mid(moves.filter((x) => x.refused).map((x) => x.ms)),
      ].join(" · "),
    );
} finally {
  chrome.kill();
  server.close();
  server.closeAllConnections();
  await wait(1000);
  rmSync(work, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 300,
  });
}
