#!/usr/bin/env node
/**
 * Éprouve le socle navigateur dans de VRAIS navigateurs, sous la VRAIE
 * politique de contenu de Nodefony (`SecurityHeaders`).
 *
 *   node tests/browsers/run.mjs                    Chrome et Firefox
 *   node tests/browsers/run.mjs safari             Safari (ouvre un onglet)
 *   node tests/browsers/run.mjs chrome firefox safari
 *
 * Aucun pilote : la page rapporte elle-même ses résultats au serveur. Un
 * navigateur demandé et introuvable fait ÉCHOUER la passe, il n'est pas sauté.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineSecurityConfig, SecurityHeaders } from "@nodefony/security";
import { rolldown } from "rolldown";
import { build, createServer } from "vite";
import { clientBuildConfigs } from "../../build/clientBuild.ts";
// La règle que @nodefony/frontend applique au build de toute application.
import { assetsInlineLimit } from "../../../frontend/dist/nodefony/src/presets/compose.js";

const PACKAGE = path.resolve(import.meta.dirname, "../..");
const wanted = process.argv.slice(2);
if (wanted.length === 0) wanted.push("chrome", "firefox");

const CANDIDATES = {
  chrome: {
    darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
    linux: ["/usr/bin/google-chrome", "/usr/bin/chromium"],
    win32: ["C:/Program Files/Google/Chrome/Application/chrome.exe"],
  },
  firefox: {
    darwin: ["/Applications/Firefox.app/Contents/MacOS/firefox"],
    linux: ["/usr/bin/firefox", "/snap/bin/firefox"],
    win32: ["C:/Program Files/Mozilla Firefox/firefox.exe"],
  },
  safari: { darwin: ["/Applications/Safari.app/Contents/MacOS/Safari"] },
};
const binaries = wanted.map((name) => {
  const found = CANDIDATES[name]?.[process.platform]?.find(existsSync);
  if (found === undefined) throw new Error(`navigateur introuvable : ${name}`);
  return [name, found];
});

const work = mkdtempSync(path.join(tmpdir(), "nf-media-browsers-"));
const app = path.join(work, "app");
const fixture = path.join(app, "node_modules", "media-fixture");
const probe = path.join("probe", "files", "client");
const src = path.join(work, "src-tree");
cpSync(path.join(PACKAGE, "src"), path.join(src, "src"), { recursive: true });
cpSync(path.join(PACKAGE, "tests/fixtures/client"), path.join(src, probe), {
  recursive: true,
});
process.chdir(PACKAGE);
for (const { output, ...input } of clientBuildConfigs({
  srcDir: src,
  outDir: fixture,
})) {
  const bundle = await rolldown(input);
  await bundle.write(output);
  await bundle.close();
}
const json = (file, value) => writeFileSync(file, JSON.stringify(value));
json(path.join(fixture, "package.json"), {
  name: "media-fixture",
  version: "0.0.0",
  type: "module",
  exports: "./probe/files/client/index.js",
});
json(path.join(app, "package.json"), {
  name: "app",
  private: true,
  type: "module",
  dependencies: { "media-fixture": "0.0.0" },
});
writeFileSync(
  path.join(app, "index.html"),
  '<!doctype html><html lang="fr"><head><title>Banc @nodefony/media</title><script type="module" src="/main.js"></script></head><body>Banc en cours…</body></html>',
);
writeFileSync(
  path.join(app, "main.js"),
  `import * as media from "media-fixture";
const limit = (promise) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error("délai dépassé")), 8000))]);
const offline = (channels) => new OfflineAudioContext(channels, 12800, 48000);
const wav = () => {
  const view = new DataView(new ArrayBuffer(844));
  const text = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 836, true); text(8, "WAVEfmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true); view.setUint16(34, 8, true); text(36, "data"); view.setUint32(40, 800, true);
  return new Blob([view.buffer], { type: "audio/wav" });
};
const cases = {
  worker: () => new Promise((ok, no) => {
    const worker = media.startEcho();
    worker.onmessage = (event) => { ok(event.data.join()); worker.terminate(); };
    worker.onerror = () => no(new Error("Worker en erreur"));
    worker.postMessage(21);
  }),
  rust: async () => {
    const context = offline(2);
    const node = await media.createGain(context, { module: await media.loadGain(), channels: 2, gain: 0.25 });
    const source = new ConstantSourceNode(context);
    source.connect(node).connect(context.destination);
    source.start();
    const samples = (await context.startRendering()).getChannelData(0);
    return String(samples[samples.length - 1]);
  },
  fallback: async () => {
    const context = offline(1);
    const node = await media.createFallback(context);
    const alive = new Promise((ok) => { node.port.onmessage = (event) => ok(event.data); });
    node.connect(context.destination);
    await context.startRendering();
    return alive;
  },
  blobAudio: () => new Promise((ok, no) => {
    const audio = new Audio();
    audio.onloadedmetadata = () => ok("lu");
    audio.onerror = () => no(new Error("média refusé"));
    audio.src = URL.createObjectURL(wav());
  }),
};
const results = {};
for (const [name, run] of Object.entries(cases)) {
  try { results[name] = await limit(run()); }
  catch (error) { results[name] = error.code && typeof error.code === "string" ? error.code : "✗ " + error.message; }
}
const answer = await fetch("/report", { method: "POST", body: JSON.stringify(results) });
const next = await answer.text();
if (next) location.replace(next);
else document.body.textContent = "Banc terminé, vous pouvez fermer cet onglet.";
`,
);

/** La politique que l'application servirait, contributions du module comprises. */
function policy(wasm) {
  const { headers } = defineSecurityConfig({
    headers: {
      cspSources: {
        media: {
          "media-src": ["'self'", "blob:"],
          ...(wasm ? { "script-src": ["'wasm-unsafe-eval'"] } : {}),
        },
      },
    },
  });
  // Même fusion que le pare-feu : compléter la directive, ou la créer.
  const directives = new Map(
    headers.csp
      .split(";")
      .map((part) => part.trim().split(/\s+/u))
      .map(([name, ...sources]) => [name, sources]),
  );
  for (const [name, sources] of Object.entries(headers.cspSources.media))
    directives.set(name, [...(directives.get(name) ?? []), ...sources]);
  const csp = [...directives].map((d) => d.flat().join(" ")).join("; ");
  return new SecurityHeaders({ ...headers, csp });
}

const NONCE = "NONCE_DE_LA_REPONSE";
const steps = [];
for (const mode of ["production", "développement"])
  for (const page of ["nonce", "statique"])
    for (const wasm of [true, false])
      steps.push({
        mode,
        page,
        wasm,
        headers: policy(wasm),
        expected: {
          worker: `42,63,${wasm ? "ok" : "wasm-blocked"}`,
          rust: wasm ? "0.25" : "wasm-blocked",
          fallback: page === "nonce" ? "alive" : "processor-refused",
          blobAudio: "lu",
        },
      });

const viteConfig = {
  root: app,
  configFile: false,
  logLevel: "error",
  worker: { format: "es" },
  html: { cspNonce: NONCE },
  build: { assetsInlineLimit },
};
await build(viteConfig);
const vite = await createServer({
  ...viteConfig,
  server: { middlewareMode: true, hmr: false, ws: false },
});

let current = 0;
let report = () => "";
const TYPES = {
  ".js": "text/javascript",
  ".html": "text/html; charset=utf-8",
  ".wasm": "application/wasm",
};

async function answer(request, response) {
  const { pathname } = new URL(request.url, "http://localhost");
  if (pathname === "/report") {
    let body = "";
    for await (const chunk of request) body += chunk;
    response.end(report(JSON.parse(body)));
    return;
  }
  const step = steps[current];
  const nonce = randomBytes(16).toString("base64");
  const isPage = pathname === "/";
  const file = isPage
    ? step.headers.headersForServedFile(false)
    : step.headers.headersForResource(
        /\.m?js$/u.test(pathname) ? "script" : "other",
        false,
      );
  for (const [name, value] of Object.entries(file))
    response.setHeader(name, value);
  if (isPage && step.page === "nonce")
    response.setHeader("content-security-policy", step.headers.cspFor(nonce));
  response.setHeader("cache-control", "no-store");
  if (isPage) {
    const html =
      step.mode === "production"
        ? readFileSync(path.join(app, "dist/index.html"), "utf8")
        : await vite.transformIndexHtml(
            "/",
            readFileSync(path.join(app, "index.html"), "utf8"),
          );
    response.setHeader("content-type", TYPES[".html"]);
    response.end(html.replaceAll(NONCE, nonce));
    return;
  }
  if (step.mode !== "production" && !pathname.startsWith("/absent.")) {
    vite.middlewares(request, response);
    return;
  }
  const served = path.join(app, "dist", pathname);
  if (!existsSync(served)) {
    response.writeHead(404).end();
    return;
  }
  response.setHeader(
    "content-type",
    TYPES[path.extname(served)] ?? "application/octet-stream",
  );
  response.end(readFileSync(served));
}
const server = http.createServer((request, response) => {
  answer(request, response).catch((/** @type {unknown} */ error) => {
    console.error(error);
    response.writeHead(500).end();
  });
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${server.address().port}/`;

let failures = 0;
for (const [name, binary] of binaries) {
  current = 0;
  const profile = path.join(work, `profile-${name}`);
  mkdirSync(profile);
  const done = new Promise((finish) => {
    const guard = setTimeout(() => {
      const step = steps[current];
      console.error(`✗ ${name} : aucun rapport (${step.mode}, ${step.page})`);
      failures++;
      finish();
    }, 90_000);
    report = (results) => {
      const step = steps[current];
      const label = `${name} · ${step.mode} · page ${step.page} · wasm ${step.wasm}`;
      const wrong = Object.entries(step.expected).filter(
        ([key, value]) => results[key] !== value,
      );
      failures += wrong.length;
      console.log(`${wrong.length === 0 ? "✓" : "✗"} ${label}`);
      for (const [key, value] of wrong)
        console.log(`    ${key} : « ${results[key]} », « ${value} » attendu`);
      current++;
      if (current < steps.length) return `${origin}?${name}=${current}`;
      clearTimeout(guard);
      setTimeout(finish, 300);
      return "";
    };
  });
  if (name === "safari") {
    // Le Safari de l'utilisateur : un onglet s'ouvre, rien n'est fermé.
    spawnSync("/usr/bin/open", ["-a", "Safari", origin]);
    await done;
    continue;
  }
  const args =
    name === "chrome"
      ? [
          "--headless=new",
          `--user-data-dir=${profile}`,
          "--no-first-run",
          "--autoplay-policy=no-user-gesture-required",
          origin,
        ]
      : ["--headless", "--no-remote", "--profile", profile, origin];
  const child = spawn(binary, args, { stdio: "ignore" });
  const exited = new Promise((ok) => child.once("exit", ok));
  await done;
  child.kill();
  await exited;
}

await vite.close();
server.closeAllConnections();
server.close();
rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? "Tout est conforme." : `${failures} écart(s).`);
process.exit(failures === 0 ? 0 : 1);
