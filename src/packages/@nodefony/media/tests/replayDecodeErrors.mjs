// Rejoue dans Chrome les octets gardés par chromeDecodeErrors.mjs : depuis le
// début, puis en entrant par chaque image clé — quelle entrée est refusée ?
//
//   [NF_NO_HW=1] node frontend/src/tests/replayDecodeErrors.mjs <dossier err…>
//
// Rendu : par piste vidéo, une ligne par entrée (« ok », images décodées, ou le
// refus et la taille de l'image en cause). NF_NO_HW=1 : décodage logiciel.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const [folder] = process.argv.slice(2);
if (folder === undefined)
  throw new Error("usage : replayDecodeErrors.mjs <dossier>");
const names = readdirSync(folder).filter((f) => /^\d+-v\d+\.mp4$/.test(f));
const tracks = Map.groupBy(names.toSorted(), (f) => /-(v\d+)\./.exec(f)[1]);
/** Les instants (s) des images clés d'une piste recollée. */
const keysOf = (files) =>
  execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v",
      "-of",
      "csv=p=0",
      "-show_entries",
      "packet=pts_time,flags",
      "-i",
      "pipe:0",
    ],
    { input: Buffer.concat(files.map((f) => readFileSync(join(folder, f)))) },
  )
    .toString()
    .split("\n")
    .filter((l) => l.includes("K"))
    .map((l) => Number.parseFloat(l));

const server = http.createServer((q, s) => {
  const name = q.url.slice(1);
  if (names.includes(name)) s.end(readFileSync(join(folder, name)));
  else {
    s.setHeader("content-type", "text/html");
    s.end("<!doctype html><video muted></video>");
  }
});
await new Promise((r) => {
  server.listen(0, "127.0.0.1", r);
});
const profile = mkdtempSync(join(tmpdir(), "nodefony-replay-"));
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
    ...(process.env.NF_NO_HW === "1"
      ? ["--disable-accelerated-video-decode"]
      : []),
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
/** Dans la page : pousse les octets, se place à `at`, lit 2,5 s. */
const play = async (files, at) => {
  const { MediaSource, document } = globalThis;
  const v = document.querySelector("video");
  const ms = new MediaSource();
  let error = null;
  v.addEventListener("error", () => {
    error = v.error?.message ?? null;
  });
  v.src = URL.createObjectURL(ms);
  await new Promise((r) => {
    ms.addEventListener("sourceopen", r, { once: true });
  });
  const sb = ms.addSourceBuffer("video/mp4;codecs=avc1.640028");
  for (const f of files) {
    const bytes = await (await fetch("/" + f)).arrayBuffer();
    if (error !== null) break;
    sb.appendBuffer(bytes);
    await new Promise((r) => {
      sb.addEventListener("updateend", r, { once: true });
    });
  }
  v.currentTime = at ?? v.buffered.start(0) + 0.001;
  void v.play().catch(() => undefined);
  if (ms.readyState === "open") ms.endOfStream();
  const end = performance.now() + 2500;
  while (v.error === null && !v.ended && performance.now() < end)
    await new Promise((r) => {
      setTimeout(r, 50);
    });
  return { error, frames: v.getVideoPlaybackQuality().totalVideoFrames };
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
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const { targetId } = (await cmd("Target.createTarget", { url })).result;
  const { sessionId } = (
    await cmd("Target.attachToTarget", { targetId, flatten: true })
  ).result;
  await wait(1000);
  for (const [track, files] of tracks) {
    const entries = [
      ["depuis le début", null],
      ...keysOf(files).map((t) => [
        "image clé à " + t.toFixed(3) + " s",
        t + 0.02,
      ]),
    ];
    for (const [label, at] of entries) {
      const r = await cmd(
        "Runtime.evaluate",
        {
          expression:
            "(" + String(play) + ")(" + JSON.stringify(files) + "," + at + ")",
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId,
      );
      const v = r.result?.result?.value;
      if (v === undefined) throw new Error(JSON.stringify(r));
      console.log(
        track +
          " · " +
          label +
          " : " +
          (v.error === null
            ? "ok, " + v.frames + " images"
            : "REFUS " + (/size=\d+/.exec(v.error)?.[0] ?? v.error)),
      );
    }
  }
} finally {
  chrome.kill();
  server.close();
  server.closeAllConnections();
  await wait(1000);
  rmSync(profile, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 300,
  });
}
