#!/usr/bin/env node
/**
 * Mesure de référence d'un fichier son, par ffmpeg : crête et efficace (RMS)
 * par canal (`astats`), intensité intégrée, plage et crête vraie selon
 * ITU-R BS.1770 / EBU R128 (`ebur128`). Sert d'ÉTALON pour vérifier un
 * vumètre ou un relevé LUFS du navigateur sur le même fichier.
 *
 * Les deux mesures n'ont pas la même échelle de temps : `astats` porte sur
 * tout le fichier (ou la fenêtre choisie), un vumètre sur ses derniers
 * blocs. Comparer une crête à une crête, une intégrée à une intégrée.
 *
 * @usage    node scripts/levels.mjs voix.wav
 * @usage    node scripts/levels.mjs emission.ts --start 30 --duration 20
 * @option   --start     début de la fenêtre, en secondes
 * @option   --duration  durée de la fenêtre, en secondes
 * @option   --stream    piste son à mesurer (défaut `0:a:0`)
 * @requires ffmpeg dans le PATH
 * @output   JSON : `channels` (crête et RMS en dBFS), `overall`, `loudness` (I en LUFS, LRA en LU, crête vraie en dBTP)
 */
import process from "node:process";
import { fail, parseArgs, print, run } from "./lib/tools.mjs";

const { flags, rest } = parseArgs(process.argv.slice(2));
const input = rest[0];
if (input === undefined)
  fail(
    "usage : node scripts/levels.mjs <fichier> [--start s] [--duration s] [--stream 0:a:0]",
  );

const window = [
  ...(typeof flags.start === "string" ? ["-ss", flags.start] : []),
  ...(typeof flags.duration === "string" ? ["-t", flags.duration] : []),
];
const stream = typeof flags.stream === "string" ? flags.stream : "0:a:0";
const r = run("ffmpeg", [
  "-hide_banner",
  "-nostdin",
  "-nostats",
  ...window,
  "-i",
  input,
  "-map",
  stream,
  "-af",
  "astats=measure_overall=Peak_level+RMS_level:measure_perchannel=Peak_level+RMS_level,ebur128=peak=true:framelog=quiet",
  "-f",
  "null",
  "-",
]);
if (r.status !== 0)
  fail(`ffmpeg refuse l'entrée : ${r.stderr.trim().split("\n").pop()}`);

const lines = r.stderr
  .split(/\r?\n/u)
  .map((l) => l.replace(/^\[[^\]]+\]\s*/u, "").trim());
/** Les blocs d'astats : `Channel: N` puis ses mesures, et `Overall`. */
const channels = [];
let current = null;
let overall = null;
const num = (v) => (v === "-inf" ? Number.NEGATIVE_INFINITY : Number(v));
for (const l of lines) {
  const ch = /^Channel: (\d+)/u.exec(l);
  if (ch) {
    current = { channel: Number(ch[1]) };
    channels.push(current);
    continue;
  }
  if (l === "Overall") {
    overall = {};
    current = overall;
    continue;
  }
  const m = /^(Peak level|RMS level) dB: (\S+)/u.exec(l);
  if (m && current)
    current[m[1] === "Peak level" ? "peakDb" : "rmsDb"] = num(m[2]);
}
const grab = (re) => {
  // La dernière occurrence : le résumé d'ebur128 vient après les relevés en cours.
  for (let i = lines.length - 1; i >= 0; i--) {
    const hit = re.exec(lines[i]);
    if (hit) return num(hit[1]);
  }
  return null;
};
print({
  input,
  stream,
  channels,
  overall,
  loudness: {
    integratedLufs: grab(/^I:\s+(\S+) LUFS/u),
    rangeLu: grab(/^LRA:\s+(\S+) LU/u),
    truePeakDbtp: grab(/^Peak:\s+(\S+) dBFS/u),
  },
});
