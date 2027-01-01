/**
 * Banc : le retard du son d'une sortie AirPlay (ou de tout appareil), mesuré
 * à l'oreille du Mac. Deux contextes Web Audio dans Chrome, l'un sur les
 * haut-parleurs du MacBook (référence, 1 kHz), l'autre sur l'appareil visé
 * (3 kHz), lancent un bip AU MÊME instant ; ffmpeg enregistre le micro du
 * MacBook ; l'écart entre l'arrivée des deux bips (détection par Goertzel,
 * fenêtres de 5 ms) est le retard de l'appareil MOINS celui des
 * haut-parleurs (quelques dizaines de ms, lu dans outputLatency).
 *
 *   NF_CHROME_AUDIO=1 npx tsx <ce fichier> --target <début du nom de l'appareil>
 *     [--reference <début du nom>, « Haut-parleurs »] [--mic <nom avfoundation>, « Micro MacBook Pro »]
 *     [--page <adresse>, http://localhost:<port libre>] [--bips 6]
 *
 * Sans `--target`, il liste les sorties vues par Chrome. macOS (avfoundation).
 *
 * Mesure du 2026-12-22 (veille-airplay-2026-12-22.md, chemin A).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { findChrome, launchChrome } from "./headlessChrome";

const args = process.argv.slice(2);
const opt = (name: string, dflt: string): string => {
  const i = args.indexOf(name);
  const v = i >= 0 ? args.at(i + 1) : undefined;
  return v ?? dflt;
};
const TARGET = opt("--target", "");
const REFERENCE = opt("--reference", "Haut-parleurs");
const MIC = opt("--mic", "Micro MacBook Pro");
const BIPS = Number(opt("--bips", "6"));
const GAP_S = 3;
const REC = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), "output-latency-")),
  "rec.wav",
);
const RATE = 48000;

if (process.env.NF_CHROME_AUDIO !== "1")
  throw new Error("lancez avec NF_CHROME_AUDIO=1 : sinon Chrome est muet");
const found = findChrome();
if (found.path === null) throw new Error(found.reason);
// Une page vide servie en localhost : les périphériques exigent un contexte sûr.
const server = createServer((_, res) => {
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>retard d'une sortie</title>");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const PAGE = opt(
  "--page",
  `http://localhost:${(server.address() as AddressInfo).port}/`,
);
const chrome = await launchChrome(found.path, [
  "--ignore-certificate-errors",
  "--use-fake-ui-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
]);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
try {
  await chrome.cdp("Page.navigate", { url: PAGE });
  await sleep(2500);
  const devs = await chrome.evaluate<string>(
    "navigator.mediaDevices.getUserMedia({audio:true}).then(s=>{s.getTracks().forEach(t=>t.stop());return navigator.mediaDevices.enumerateDevices()}).then(l=>JSON.stringify(l.filter(d=>d.kind==='audiooutput').map(d=>({id:d.deviceId,label:d.label}))))",
  );
  const outs = JSON.parse(devs) as { id: string; label: string }[];
  console.log(
    "sorties vues par Chrome :",
    outs.map((o) => o.label).join(" | "),
  );
  const tv =
    TARGET === "" ? undefined : outs.find((o) => o.label.startsWith(TARGET));
  const local = outs.find((o) => o.label.startsWith(REFERENCE));
  if (tv === undefined || local === undefined)
    throw new Error(
      "appareil introuvable : --target ou --reference, parmi les sorties ci-dessus",
    );

  // Le micro du MacBook, enregistré pendant toute la série.
  const recS = 4 + BIPS * GAP_S + 4;
  const rec = spawn("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "avfoundation",
    "-i",
    `:${MIC}`,
    "-t",
    String(recS),
    "-ac",
    "1",
    "-ar",
    String(RATE),
    REC,
  ]);
  await sleep(1500);
  const lat = await chrome.evaluate<string>(`(async () => {
    const mk = async (id) => { const c = new AudioContext({ sinkId: id, latencyHint: "interactive" }); await c.resume(); return c; };
    const L = await mk(${JSON.stringify(local.id)}), T = await mk(${JSON.stringify(tv.id)});
    await new Promise((r) => setTimeout(r, 1500));
    const bip = (c, f) => { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = f; g.gain.value = 0.5; o.connect(g).connect(c.destination); const t = c.currentTime; o.start(t); o.stop(t + 0.04); };
    for (let i = 0; i < ${BIPS}; i++) { bip(L, 1000); bip(T, 3000); await new Promise((r) => setTimeout(r, ${GAP_S * 1000})); }
    const r = JSON.stringify({ local: { out: L.outputLatency, base: L.baseLatency, rate: L.sampleRate }, cible: { out: T.outputLatency, base: T.baseLatency, rate: T.sampleRate } });
    await L.close(); await T.close(); return r;
  })()`);
  console.log("latences annoncées (s) :", lat);
  await new Promise<void>((r) => rec.on("close", () => r()));
} finally {
  await chrome.close();
  server.close();
}

// ── Analyse : arrivées des bips 1 kHz (référence) et 3 kHz (cible) ──
const buf = fs.readFileSync(REC);
const data = buf.indexOf("data");
const pcm = new Int16Array(
  buf.buffer,
  buf.byteOffset + data + 8,
  Math.floor((buf.length - data - 8) / 2),
);
const WIN = Math.round(RATE * 0.005);
const energy = (f: number): Float64Array => {
  const n = Math.floor(pcm.length / WIN);
  const out = new Float64Array(n);
  const k = 2 * Math.cos((2 * Math.PI * f) / RATE);
  for (let w = 0; w < n; w++) {
    let s1 = 0,
      s2 = 0;
    for (const v of pcm.subarray(w * WIN, (w + 1) * WIN)) {
      const s0 = v / 32768 + k * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    out[w] = s1 * s1 + s2 * s2 - k * s1 * s2;
  }
  return out;
};
const onsets = (e: Float64Array): number[] => {
  const sorted = e.toSorted();
  const floor = sorted.at(Math.floor(sorted.length * 0.5));
  const peak = sorted.at(-1);
  if (floor === undefined || peak === undefined)
    throw new Error("enregistrement du micro vide : aucun bip à chercher");
  const th = floor + (peak - floor) * 0.25;
  const res: number[] = [];
  let last = -1e9;
  for (const [w, level] of e.entries())
    if (level > th && w - last > 1.5 / 0.005) {
      res.push(w * 0.005);
      last = w;
    }
  return res;
};
const ref = onsets(energy(1000));
const tgt = onsets(energy(3000));
console.log("bips de référence (s) :", ref.map((t) => t.toFixed(3)).join(" "));
console.log("bips de la cible  (s) :", tgt.map((t) => t.toFixed(3)).join(" "));
const gaps: number[] = [];
for (const r of ref) {
  const t = tgt.find((x) => x >= r - 0.05 && x < r + GAP_S - 0.2);
  if (t !== undefined) gaps.push((t - r) * 1000);
}
const delays = gaps.toSorted((a, b) => a - b);
console.log(
  "écarts cible − référence (ms) :",
  delays.map((d) => d.toFixed(0)).join(" "),
);
const median = delays.at(Math.floor(delays.length / 2));
const least = delays.at(0);
const most = delays.at(-1);
if (median !== undefined && least !== undefined && most !== undefined)
  console.log(
    "médiane :",
    median.toFixed(0),
    "ms ; de",
    least.toFixed(0),
    "à",
    most.toFixed(0),
    "ms",
  );
