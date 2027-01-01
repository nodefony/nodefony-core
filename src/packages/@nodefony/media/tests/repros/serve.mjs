// Sert les reproductions sur localhost, plages comprises (Safari les exige pour une <video>).
//
//   node tests/repros/serve.mjs [port]     puis ouvrir l'adresse affichée
//
// test.mp4 (la vidéo de la page WebKit) est une mire fabriquée par ffmpeg au premier
// appel, dans un dossier temporaire : rien de binaire n'est rangé dans le dépôt.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PAGES = readdirSync(import.meta.dirname).filter((f) =>
  f.endsWith(".html"),
);
const VIDEO = join(tmpdir(), "nodefony-media-repro.mp4");
const FFMPEG =
  process.env.NF_FFMPEG_PATH ?? process.env.FFMPEG_PATH ?? "ffmpeg";
const TEST_PATTERN =
  "-f lavfi -i testsrc2=size=1280x720:rate=25 -t 4 -c:v libx264 -pix_fmt yuv420p -movflags +faststart";

/** @param {string} name - le fichier demandé, déjà connu de la liste. */
const load = (name) => {
  if (name !== "test.mp4") return readFileSync(join(import.meta.dirname, name));
  if (!existsSync(VIDEO))
    execFileSync(FFMPEG, ["-v", "error", ...TEST_PATTERN.split(" "), VIDEO]);
  return readFileSync(VIDEO);
};

const server = createServer((req, res) => {
  const name = (req.url ?? "/").slice(1);
  if (name === "") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGES.map((p) => `<p><a href="/${p}">${p}</a></p>`).join(""));
    return;
  }
  if (name !== "test.mp4" && !PAGES.includes(name)) {
    res.writeHead(404).end();
    return;
  }
  const bytes = load(name);
  const headers = {
    "content-type": name.endsWith(".mp4")
      ? "video/mp4"
      : "text/html; charset=utf-8",
    "accept-ranges": "bytes",
  };
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  if (range === null) {
    res.writeHead(200, { ...headers, "content-length": bytes.length });
    res.end(bytes);
    return;
  }
  const start = Number(range[1]);
  const end = range[2]
    ? Math.min(Number(range[2]), bytes.length - 1)
    : bytes.length - 1;
  res.writeHead(206, {
    ...headers,
    "content-range": `bytes ${start}-${end}/${bytes.length}`,
    "content-length": end - start + 1,
  });
  res.end(bytes.subarray(start, end + 1));
});
server.listen(Number(process.argv[2] ?? 0), "127.0.0.1", () => {
  const address = server.address();
  if (address !== null && typeof address === "object")
    console.log(`http://127.0.0.1:${address.port}/`);
});
