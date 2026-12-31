#!/usr/bin/env node
/**
 * Banc `embed` — un lecteur embarqué d'un autre site comme source de la
 * console : ce que la capture du navigateur en rend vraiment (image, son,
 * canaux, décalage, tenue). Veille : client/media/adr/veille-sources-embarquees-2026-12-31.md
 *
 *   node frontend/src/tests/benches/embed/run.mjs <cas> [options]
 *   node frontend/src/tests/benches/embed/run.mjs list
 *
 *   --window        Chrome affiché (sinon sans écran) ; fenêtre fermée à la fin
 *   --mute          ajoute --mute-audio (la capture reste-t-elle sonore ?)
 *   --seconds <n>   durée d'une mesure (défaut 6)
 *   --slices <n>    mesures à la suite (tenue : --seconds 10 --slices 60)
 *   --cover-after <s>  avec --window : la scène est glissée sous la console après s secondes
 *   --manual        avec --window : rien ne répond à la place de la personne (ni la demande
 *                   de capture, ni la lecture avec son) ; cas `stage` : cliquer « Start »
 *                   dans la scène puis autoriser ; autres cas : choisir l'onglet EMBED-STAGE
 *   --no-front      avec --window : la console n'est pas remise devant avant la demande (refus attendu)
 *   --url <adresse> --api youtube   pour le cas `real` ; --referrer no-referrer : sans en-tête Referer
 *   --chrome <ch>   le Chrome à lancer
 *
 * Deux serveurs locaux : la console sur http://localhost, le faux lecteur sur
 * http://127.0.0.1 — un AUTRE site, donc une iframe hors processus, comme un
 * vrai lecteur. Rien ne sort de la machine. Les sons d'essai sont à -40 dBFS
 * au plus ; sans --window ils ne s'entendent pas (le son de l'onglet capturé
 * est coupé par suppressLocalAudioPlayback ou par --mute).
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes("--" + name);
const value = (name, fallback) => {
  const i = args.indexOf("--" + name);
  return i < 0 ? fallback : args[i + 1];
};
const seconds = Number(value("seconds", 6));
const slices = Number(value("slices", 1));
const OFF = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};
const SELF = ["--auto-accept-this-tab-capture"];
const STAGE = ["--auto-select-tab-capture-source-by-title=EMBED-STAGE"];

/** Chaque cas : la voie, ses réglages, et les drapeaux qui répondent à la demande du navigateur à la place de la personne. */
const CASES = {
  reference: {
    run: "reference",
    flags: [],
    o: {},
    what: "le son d'essai lu sans capture : les niveaux de référence",
  },
  "self-crop": {
    run: "self",
    flags: SELF,
    o: { how: "crop" },
    what: "son onglet, lecteur recadré (cropTo) : le son contient-il la console ?",
  },
  "self-restrict": {
    run: "self",
    flags: SELF,
    o: { how: "restrict" },
    what: "restrictTo sur une boîte isolée autour de l'iframe",
  },
  "self-restrict-frame": {
    run: "self",
    flags: SELF,
    o: { how: "restrictFrame" },
    what: "restrictTo sur l'iframe elle-même",
  },
  "self-own": {
    run: "self",
    flags: SELF,
    o: { how: "crop", audio: { restrictOwnAudio: true } },
    what: "restrictOwnAudio : que reste-t-il du lecteur et de la console ?",
  },
  "self-own-quiet": {
    run: "self",
    flags: SELF,
    o: {
      how: "crop",
      audio: { restrictOwnAudio: true, suppressLocalAudioPlayback: true },
    },
    what: "restrictOwnAudio + suppressLocalAudioPlayback",
  },
  "self-samesite": {
    run: "self",
    flags: SELF,
    samesite: true,
    o: { how: "crop", audio: { restrictOwnAudio: true } },
    what: "restrictOwnAudio, lecteur du même site (même processus)",
  },
  "self-raw": {
    run: "self",
    flags: SELF,
    o: { how: "crop", audio: OFF },
    what: "son de son propre onglet, traitements coupés : niveaux exacts du lecteur ET de la console",
  },
  "self-own-raw": {
    run: "self",
    flags: SELF,
    o: { how: "crop", audio: { restrictOwnAudio: true, ...OFF } },
    what: "restrictOwnAudio, traitements coupés",
  },
  "self-restrict-frame-isolated": {
    run: "self",
    flags: SELF,
    o: { how: "restrictFrameIsolated" },
    what: "restrictTo sur l'iframe, elle-même isolée (isolation: isolate)",
  },
  tab: {
    run: "tab",
    flags: STAGE,
    o: { how: "crop" },
    what: "scène à part : recadrage par postMessage, son de la scène seule",
  },
  "tab-one-gesture": {
    run: "tab",
    flags: STAGE,
    oneGesture: true,
    o: { how: "crop" },
    what: "ouvrir la scène ET capturer dans le même geste (non conclu : à rejouer avec --window)",
  },
  "tab-restrict": {
    run: "tab",
    flags: STAGE,
    o: { how: "restrict" },
    what: "scène à part, restrictTo par postMessage",
  },
  "tab-raw": {
    run: "tab",
    flags: STAGE,
    o: { how: "crop", audio: { suppressLocalAudioPlayback: true, ...OFF } },
    what: "les traitements du navigateur coupés",
  },
  "tab-processed": {
    run: "tab",
    flags: STAGE,
    o: {
      how: "crop",
      audio: {
        suppressLocalAudioPlayback: true,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    },
    what: "les traitements demandés : que font-ils au son ?",
  },
  "tab-loud": {
    run: "tab",
    flags: STAGE,
    o: { how: "crop", audio: true },
    what: "sans suppressLocalAudioPlayback",
  },
  "tab-two": {
    run: "tab",
    flags: STAGE,
    o: { how: "crop", players: 2, audioEach: true },
    what: "deux lecteurs dans une scène : UNE demande, deux images, UN son mêlé",
  },
  "tab-two-rect": {
    run: "tab",
    flags: STAGE,
    o: {
      how: "rect",
      players: 2,
      audio: { suppressLocalAudioPlayback: true, ...OFF },
    },
    what: "deux lecteurs, capture entière, chaque image prise à sa place par qui la lit",
  },
  "tab-two-rect-seq": {
    run: "tab",
    flags: STAGE,
    o: {
      how: "rect",
      players: 2,
      sequential: true,
      audio: { suppressLocalAudioPlayback: true, ...OFF },
    },
    what: "idem, les deux images lues l'une après l'autre",
  },
  "tab-clone": {
    run: "tab",
    flags: STAGE,
    o: {
      how: "crop",
      cloneFirst: true,
      audio: { suppressLocalAudioPlayback: true, ...OFF },
    },
    what: "un lecteur, la piste clonée avant d'être recadrée",
  },
  "tab-fill": {
    run: "tab",
    flags: STAGE,
    o: {
      how: "none",
      fill: true,
      audio: { suppressLocalAudioPlayback: true, ...OFF },
    },
    what: "le lecteur remplit la scène : aucun recadrage, ni Region ni Element Capture",
  },
  stage: {
    run: "tab",
    flags: SELF,
    o: { by: "stage", how: "none", fill: true },
    stageAudio: { suppressLocalAudioPlayback: true, ...OFF },
    what: "la scène se capture elle-même (preferCurrentTab), la console lit son flux par la fenêtre",
  },
  "stage-restrict": {
    run: "tab",
    flags: SELF,
    o: { by: "stage", how: "restrict" },
    stageAudio: { suppressLocalAudioPlayback: true, ...OFF },
    what: "idem, restrictTo sur la boîte du lecteur (Element Capture veut l'auto-capture)",
  },
  real: {
    run: "tab",
    flags: STAGE,
    o: {
      how: "none",
      fill: true,
      audio: { suppressLocalAudioPlayback: true, ...OFF },
    },
    real: true,
    what: "un vrai lecteur : --url <adresse d'embarquement> [--api youtube]",
  },
  "tab-nopopup": {
    run: "tab",
    flags: STAGE,
    o: {
      how: "crop",
      popup: false,
      audio: { suppressLocalAudioPlayback: true, ...OFF },
    },
    what: "la scène en onglet (pas en fenêtre) : cachée derrière la console",
  },
};

const name = args[0];
if (!name || name === "list" || (!CASES[name] && name !== "support")) {
  for (const [k, c] of Object.entries(CASES)) console.log(k.padEnd(22), c.what);
  console.log(
    "support".padEnd(22),
    "ce que ce Chrome sait faire (CropTarget, RestrictionTarget, contraintes)",
  );
  process.exit(name && name !== "list" ? 1 : 0);
}

const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
};
const serve = (host) =>
  new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const path =
        new URL(req.url, "http://x").pathname.slice(1) || "console.html";
      if (!/^[a-z.]+\.(html|js)$/.test(path))
        return void res.writeHead(404).end();
      try {
        const body = readFileSync(join(here, path));
        res
          .writeHead(200, {
            "content-type": TYPES[path.split(".").pop()],
            "cache-control": "no-store",
          })
          .end(body);
      } catch {
        res.writeHead(404).end();
      }
    });
    server.listen(0, host, () => resolve(server));
  });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const consoleServer = await serve("localhost");
const playerServer = await serve("127.0.0.1");
const consoleUrl = "http://localhost:" + consoleServer.address().port;
const c = CASES[name] ?? { run: "support", flags: [], o: {} };
const playerOrigin =
  (c.samesite ? "http://localhost:" : "http://127.0.0.1:") +
  playerServer.address().port;
if (c.samesite) {
  // Même site, autre origine : le serveur du lecteur écoute aussi sur localhost.
  await new Promise((r) => playerServer.close(r));
  await new Promise((r) =>
    playerServer.listen(Number(playerOrigin.split(":").pop()), "localhost", r),
  );
}

const chrome = value(
  "chrome",
  process.env.NODEFONY_CHROME ??
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
);
const profile = mkdtempSync(join(tmpdir(), "embed-bench-"));
const port = 9500 + Math.floor(Math.random() * 400);
const proc = spawn(
  chrome,
  [
    ...(flag("window")
      ? ["--window-size=700,420", "--window-position=20,40"]
      : ["--headless=new", "--window-size=1000,700"]),
    "--remote-debugging-port=" + port,
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-popup-blocking",
    ...(flag("mute") ? ["--mute-audio"] : []),
    ...(flag("manual")
      ? []
      : ["--autoplay-policy=no-user-gesture-required", ...c.flags]),
    consoleUrl + "/",
  ],
  { stdio: "ignore" },
);
const stop = () => {
  proc.kill();
  consoleServer.close();
  playerServer.close();
  setTimeout(() => {
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {}
    process.exit(0);
  }, 800);
};
process.on("SIGINT", stop);

let targets = null;
for (
  let i = 0;
  i < 60 && !targets?.some((t) => t.title === "EMBED-CONSOLE");
  i++
) {
  await wait(250);
  try {
    targets = await (await fetch("http://127.0.0.1:" + port + "/json")).json();
  } catch {}
}
const page = targets?.find((t) => t.title === "EMBED-CONSOLE");
if (!page) {
  console.error("Chrome n'a pas ouvert la console");
  stop();
} else {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (m) => {
    const j = JSON.parse(m.data);
    if (j.id) pending.get(j.id)?.(j);
  });
  const send = (method, params = {}) =>
    new Promise((r) => {
      pending.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await wait(800);
  const options = {
    ...c.o,
    player: playerOrigin,
    seconds,
    slices,
    own: c.run === "self" ? 0.003 : 0,
  };
  if (c.real) {
    // {origin} : l'origine de la console, que certains lecteurs demandent dans leur adresse.
    options.url = value("url")?.replaceAll(
      "{origin}",
      encodeURIComponent(consoleUrl),
    );
    options.api = value("api");
    options.referrer = value("referrer");
    if (!options.url) throw new Error("--url manque");
  }
  if (flag("manual")) options.button = true;
  if (c.stageAudio && !flag("manual")) {
    // Le geste se fait DANS la scène : ici le lanceur, dans la console une personne.
    void (async () => {
      let stage = null;
      for (let i = 0; i < 60 && !stage; i++) {
        await wait(250);
        stage = (
          await (await fetch("http://127.0.0.1:" + port + "/json")).json()
        ).find((t) => t.title === "EMBED-STAGE");
      }
      if (!stage) return;
      const s = new WebSocket(stage.webSocketDebuggerUrl);
      await new Promise((r) => s.addEventListener("open", r, { once: true }));
      await wait(1200);
      s.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: {
            expression: "captureSelf(" + JSON.stringify(c.stageAudio) + ")",
            awaitPromise: true,
            userGesture: true,
          },
        }),
      );
    })();
  }

  // Deux gestes : ouvrir la scène, puis demander la capture (sauf `oneGesture`, pour voir le refus).
  if (c.run === "tab" && !c.oneGesture)
    await send("Runtime.evaluate", {
      expression: "bench.prepare(" + JSON.stringify(options) + ")",
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
  // Une personne qui clique dans la console la fait passer devant : une page qui n'est pas devant se voit refuser la capture.
  if (c.run === "tab" && !c.stageAudio && flag("window") && !flag("no-front")) {
    await send("Page.bringToFront");
    await wait(500);
  }
  const coverAfter = Number(value("cover-after", 0));
  if (coverAfter > 0)
    setTimeout(() => {
      void (async () => {
        await send("Runtime.evaluate", { expression: "bench.cover()" });
        await wait(300);
        await send("Page.bringToFront");
      })();
    }, coverAfter * 1000);
  const expression =
    c.run === "support"
      ? "bench.support()"
      : "bench.run(" +
        JSON.stringify(c.run) +
        "," +
        JSON.stringify(options) +
        ")";
  const budget = (seconds * slices * 1.3 + (flag("manual") ? 150 : 40)) * 1000;
  const answer = await Promise.race([
    send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    }),
    wait(budget).then(() => ({
      result: {
        result: {
          value: {
            error:
              "délai dépassé : la demande de capture est restée sans réponse ?",
          },
        },
      },
    })),
  ]);
  const out =
    answer.result?.result?.value ?? answer.result?.exceptionDetails ?? answer;
  console.log(
    JSON.stringify(
      {
        case: name,
        what: c.what,
        mute: flag("mute"),
        window: flag("window"),
        ...out,
      },
      null,
      1,
    ),
  );
  stop();
}
