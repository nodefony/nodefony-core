// Chrome entre-t-il par CHAQUE image clé d'un enregistrement ? Chaque clé
// signalée devient le début d'un segment, passé au relais du direct
// (`liveEntrySegment`) puis à un vrai hls.js. Là où `liveEntry.mjs` tire des
// instants, rien n'échappe ici : un cas à 1 sur 150 est vu à coup sûr.
//
//   node frontend/src/tests/entryKeys.mjs <fichier.ts>…   (~7 clés par seconde)
//
// `NF_RAW=1` : sans réparation, le témoin. `NF_ONLY=<rang,rang>` : ces clés seules ;
// `NF_REPEAT=<n>` : n fois chacune, pour un refus qui ne vient pas à chaque coup.
// `NF_NO_HW=1` : décodage logiciel. `NF_MEDIA=<client/media>` : une autre version.
// `NF_HLS=<hls.js>` : une autre version de hls.js.
// `NF_LANES=<n>` : lectures menées ensemble (6).
// `NF_IMAGES=1` : sans navigateur, ffmpeg décode chaque segment réparé et compare
// ses images (MD5) à celles de l'enregistrement lu d'un trait.
// `NF_TWICE=1` : sans navigateur, ffmpeg lit l'image clé et la suivante, puis TOUTE
// l'entrée, sans vider sa mémoire : ce que fait Chrome quand il change de
// décodeur au départ. `NF_LOG=1` : le journal interne des décodeurs de Chrome
// (domaine `Media` du protocole), chaque message compté.
// Enregistrer : ffmpeg … -map 0:v:0 -c copy -f mpegts <fichier.ts>
// Rendu : une ligne par clé refusée ou sans image, puis le bilan.
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { rolldown } from "rolldown";

const sources = process.argv.slice(2);
if (sources.length === 0)
  throw new Error("usage : entryKeys.mjs <fichier.ts>…");
const only = process.env.NF_ONLY?.split(",").map(Number);
const raw = process.env.NF_RAW === "1";
/** Pages de lecture menées ensemble. */
const LANES = Number(process.env.NF_LANES ?? 6);
/** Images clés gardées derrière celle d'entrée. */
const FOLLOWING = 2;

const work = mkdtempSync(join(tmpdir(), "nodefony-keys-"));
const media =
  process.env.NF_MEDIA ??
  fileURLToPath(new URL("../src", import.meta.url));
const lib = (path) => join(media, path);
const entry = join(work, "entry.ts");
writeFileSync(
  entry,
  "export { splitNals } from " +
    JSON.stringify(lib("format/h264.ts")) +
    ";\nexport { liveEntrySegment } from " +
    JSON.stringify(lib("server/liveRelay.ts")) +
    ";\nexport { elementaryStream, pidOf, payloadAt, psiOf, videoPidOf } from " +
    JSON.stringify(lib("format/mpegts.ts")) +
    ";\n",
);
const built = await rolldown({ input: entry, logLevel: "silent" });
const { output } = await built.generate({
  codeSplitting: false,
  format: "esm",
});
await built.close();
const libFile = join(work, "lib.mjs");
writeFileSync(libFile, output[0].code);
const {
  elementaryStream,
  liveEntrySegment,
  payloadAt,
  pidOf,
  psiOf,
  splitNals,
  videoPidOf,
} = await import(pathToFileURL(libFile).href);

const segments = [];
for (const file of sources) {
  const ts = new Uint8Array(readFileSync(file));
  const psi = psiOf(ts);
  const pid = psi === null ? null : videoPidOf(psi);
  if (pid === null) throw new Error("pas de vidéo H.264 : " + file);
  const keys = [];
  for (let i = 0; i + 188 <= ts.length; i += 188)
    if (
      pidOf(ts, i) === pid &&
      (ts[i + 1] & 0x40) !== 0 &&
      payloadAt(ts, i) > i + 5 &&
      (ts[i + 5] & 0x40) !== 0
    )
      keys.push(i);
  for (const [n, from] of keys.entries()) {
    const to = keys[n + 1 + FOLLOWING];
    if (to !== undefined)
      segments.push({ file, n, psi, body: ts.subarray(from, to) });
  }
}
const segment = ({ psi, body }) => {
  const ts = new Uint8Array(psi.length + body.length);
  ts.set(psi);
  ts.set(body, psi.length);
  return raw ? ts : liveEntrySegment(ts, null);
};

if (process.env.NF_TWICE === "1") {
  /** Images relues en tout : la mémoire a le temps de déborder. */
  const LENGTH = 12;
  const todo = segments
    .map((_, i) => i)
    .filter((i) => only?.includes(i) ?? true);
  const total = todo.length;
  let refused = 0;
  const lane = async (n) => {
    const path = join(work, "lane" + n + ".h264");
    for (let i = todo.shift(); i !== undefined; i = todo.shift()) {
      const ts = segment(segments[i]);
      const nals = splitNals(
        elementaryStream(ts, videoPidOf(segments[i].psi), ts.length),
      );
      // Chaque image commence par un délimiteur (type 9).
      const cuts = nals.flatMap((nal, k) => (nal.type === 9 ? [k] : []));
      const images = (count) =>
        nals
          .slice(0, cuts[count] ?? nals.length)
          .flatMap(({ data }) => [Uint8Array.of(0, 0, 0, 1), data]);
      writeFileSync(path, Buffer.concat([...images(2), ...images(LENGTH)]));
      const { stderr } = await promisify(execFile)(
        "ffmpeg",
        "-v error -err_detect explode -threads 1 -i"
          .split(" ")
          .concat(path, "-f", "null", "-"),
      ).catch((/** @type {unknown} */ e) => e);
      if (!/error|exceeds|illegal|failure/i.test(stderr)) continue;
      refused++;
      console.log("clé " + i + " : " + stderr.split("\n")[0]);
    }
  };
  await Promise.all(Array.from({ length: 6 }, (_, n) => lane(n)));
  console.log(total + " images clés relues · " + refused + " refusées");
  rmSync(work, { recursive: true, force: true });
  process.exit(0);
}

/** Le MD5 de chaque image décodée d'un fichier, dans l'ordre d'affichage. */
const imagesOf = async (path) => {
  const { stdout } = await promisify(execFile)(
    "ffmpeg",
    ["-v", "quiet", "-i", path, "-an", "-f", "framemd5", "-"],
    { maxBuffer: 1 << 28 },
  );
  return stdout
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("#"))
    .map((l) => l.split(",").at(-1).trim());
};
if (process.env.NF_IMAGES === "1") {
  const truth = new Map();
  for (const file of sources) truth.set(file, new Set(await imagesOf(file)));
  const todo = segments
    .map((_, i) => i)
    .filter((i) => only?.includes(i) ?? true);
  let total = 0;
  let wrong = 0;
  let keys = 0;
  const lane = async (n) => {
    const path = join(work, "lane" + n + ".ts");
    for (let i = todo.shift(); i !== undefined; i = todo.shift()) {
      writeFileSync(path, segment(segments[i]));
      const images = await imagesOf(path);
      const good = truth.get(segments[i].file);
      const bad = images.flatMap((md5, k) => (good.has(md5) ? [] : [k]));
      keys++;
      total += images.length;
      wrong += bad.length;
      if (bad.length > 0 || images.length === 0)
        console.log(
          "clé " +
            i +
            " : " +
            images.length +
            " images, fausses : " +
            bad.join(" "),
        );
    }
  };
  await Promise.all(Array.from({ length: 6 }, (_, n) => lane(n)));
  console.log(keys + " clés · " + total + " images · " + wrong + " fausses");
  rmSync(work, { recursive: true, force: true });
  process.exit(0);
}

const hls = readFileSync(
  process.env.NF_HLS ??
    createRequire(import.meta.url).resolve("hls.js/dist/hls.min.js"),
);
const server = http.createServer((q, s) => {
  const m = /^\/(\d+)\.(m3u8|ts)$/.exec(q.url);
  if (q.url === "/hls.js") s.end(hls);
  else if (m === null) {
    s.setHeader("content-type", "text/html");
    s.end("<!doctype html><body><script src=/hls.js></script>");
  } else if (m[2] === "ts") s.end(segment(segments[Number(m[1])]));
  else
    s.end(
      "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:3,\n" +
        m[1] +
        ".ts\n#EXT-X-ENDLIST\n",
    );
});
await new Promise((r) => {
  server.listen(0, "127.0.0.1", r);
});

/** Dans la page : lire le segment `i`, rendre l'erreur et le nombre d'images. */
const play = async (i) => {
  const { document } = globalThis;
  const v = document.createElement("video");
  v.muted = true;
  document.body.append(v);
  const h = new globalThis.Hls({ enableWorker: false });
  // Comme `createPlayer` : partir de l'image clé de tête. Livré à lui-même,
  // hls.js saute 0,1 s après le début, parfois au-delà d'une 2e image clé.
  h.on(globalThis.Hls.Events.BUFFER_APPENDED, () => {
    const start = v.buffered.length > 0 ? v.buffered.start(0) : 0;
    if (v.currentTime < start) v.currentTime = start + 0.05;
  });
  h.loadSource("/" + i + ".m3u8");
  h.attachMedia(v);
  v.playbackRate = 4;
  v.play().catch(() => undefined);
  const start = performance.now();
  while (
    v.error === null &&
    !v.ended &&
    performance.now() - start < 8000 &&
    !(v.duration > 0 && v.currentTime > v.duration - 0.3)
  )
    await new Promise((r) => {
      setTimeout(r, 15);
    });
  const out = {
    error: v.error?.message ?? null,
    images: v.getVideoPlaybackQuality().totalVideoFrames,
  };
  h.destroy();
  v.remove();
  return out;
};

const chrome = spawn(
  process.env.NF_CHROME ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    "--headless=new",
    "--remote-debugging-port=0",
    "--user-data-dir=" + join(work, "chrome"),
    "--no-first-run",
    "--mute-audio",
    ...(process.env.NF_NO_HW === "1"
      ? ["--disable-accelerated-video-decode"]
      : []),
    "--autoplay-policy=no-user-gesture-required",
    "http://127.0.0.1:" + server.address().port + "/",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
try {
  const port = await new Promise((r) => {
    let text = "";
    chrome.stderr.on("data", (d) => {
      text += d;
      const m = /127\.0\.0\.1:(\d+)\/devtools/.exec(text);
      if (m) r(m[1]);
    });
  });
  await wait(1000);
  const tabs = await (await fetch("http://127.0.0.1:" + port + "/json")).json();
  const tab = tabs.find((t) => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => {
    ws.addEventListener("open", r);
  });
  const waiting = new Map();
  const journal = new Map();
  ws.addEventListener("message", (e) => {
    const { id, result, method, params } = JSON.parse(e.data);
    if (method === "Media.playerMessagesLogged")
      for (const { level, message } of params.messages) {
        const text = level + " " + message.replace(/\d{4,}/g, "#");
        journal.set(text, (journal.get(text) ?? 0) + 1);
      }
    waiting.get(id)?.(result?.result?.value);
    waiting.delete(id);
  });
  let seq = 0;
  const evaluate = (expression) =>
    new Promise((r) => {
      waiting.set(++seq, r);
      ws.send(
        JSON.stringify({
          id: seq,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    });
  if (process.env.NF_LOG === "1")
    ws.send(JSON.stringify({ id: ++seq, method: "Media.enable" }));
  while (!(await evaluate("typeof globalThis.Hls === 'function'")))
    await wait(50);
  const once = segments
    .map((_, i) => i)
    .filter((i) => only?.includes(i) ?? true);
  const todo = Array.from(
    { length: Number(process.env.NF_REPEAT ?? 1) },
    () => once,
  ).flat();
  const total = todo.length;
  let refused = 0;
  let empty = 0;
  const lane = async () => {
    for (let i = todo.shift(); i !== undefined; i = todo.shift()) {
      const r = await evaluate("(" + play.toString() + ")(" + i + ")");
      if (r?.error) refused++;
      else if (!(r?.images > 0)) empty++;
      else continue;
      const { file, n } = segments[i];
      console.log(
        "clé " + i + " (" + file + " n° " + n + ") : " + JSON.stringify(r),
      );
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  console.log(
    total +
      " images clés · " +
      refused +
      " refusées · " +
      empty +
      " sans image",
  );
  for (const [text, n] of [...journal].toSorted((a, b) => b[1] - a[1]))
    console.log(n + " × " + text.slice(0, 300));
  ws.close();
} finally {
  chrome.kill();
  server.close();
  await wait(500);
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
