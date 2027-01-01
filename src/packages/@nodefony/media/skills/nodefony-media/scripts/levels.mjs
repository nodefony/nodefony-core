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
 * Repères pour lire le résultat : un sinus pleine échelle rend 0 dBFS de
 * crête et −3,01 dBFS efficaces (valeur efficace BRUTE, l'échelle de la lib
 * et de l'élément `level` de GStreamer — pas la convention AES17, 3,01 dB
 * plus haut). Le silence numérique n'a pas de valeur en dB : il sort en
 * `"-inf"` (une chaîne — JSON n'a pas d'infini), et l'intensité intégrée
 * aussi quand rien ne franchit la porte absolue de −70 LUFS.
 *
 * @usage    node scripts/levels.mjs voix.wav
 * @usage    node scripts/levels.mjs emission.ts --start 30 --duration 20
 * @usage    node scripts/levels.mjs emission.ts --stream 0:a:m:language:fra
 * @option   --start     début de la fenêtre, en secondes
 * @option   --duration  durée de la fenêtre, en secondes (indispensable sur un direct)
 * @option   --stream    piste son à mesurer, en spécificateur ffmpeg (défaut `0:a:0`)
 * @option   --timeout   délai accordé à ffmpeg, en secondes (défaut 120)
 * @env      NF_FFMPEG_PATH   chemin d'ffmpeg s'il n'est pas dans le PATH (à défaut : FFMPEG_PATH)
 * @requires ffmpeg (PATH, ou variable ci-dessus)
 * @output   JSON : `channels` (crête et RMS en dBFS), `overall`, `loudness` (I en LUFS, LRA en LU, crête vraie en dBTP) ; `"-inf"` pour le silence ; code 2 si l'entrée, la piste ou l'outil manque
 */
import process from "node:process";
import {
  DEFAULT_TIMEOUT_S,
  fail,
  needInput,
  numberFlag,
  parseArgs,
  print,
  run,
} from "./lib/tools.mjs";

const USAGE =
  "node scripts/levels.mjs <fichier|url> [--start s] [--duration s] [--stream 0:a:0] [--timeout s]";
const { flags, rest } = parseArgs(process.argv.slice(2), {
  valued: ["start", "duration", "stream", "timeout"],
  usage: USAGE,
});
const input = rest[0];
if (input === undefined) fail(`usage : ${USAGE}`);
needInput(input);
const start = numberFlag(flags, "start", null);
const duration = numberFlag(flags, "duration", null, 0.1);
const timeoutS = numberFlag(flags, "timeout", DEFAULT_TIMEOUT_S, 1);

const window = [
  ...(start === null ? [] : ["-ss", String(start)]),
  ...(duration === null ? [] : ["-t", String(duration)]),
];
const stream = typeof flags.stream === "string" ? flags.stream : "0:a:0";
const r = run(
  "ffmpeg",
  [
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
  ],
  { timeoutS },
);
if (r.status !== 0)
  fail(
    /matches no streams/u.test(r.stderr)
      ? `aucune piste son « ${stream} » dans ${input} : lister les pistes par scripts/probe.mjs, puis choisir par --stream (0:a:1, 0:a:m:language:fra…).`
      : `ffmpeg refuse l'entrée : ${r.stderr.trim().split(/\r?\n/u).pop()}`,
  );

const lines = r.stderr
  .split(/\r?\n/u)
  .map((l) => l.replace(/^\[[^\]]+\]\s*/u, "").trim());
/** Les blocs d'astats : `Channel: N` puis ses mesures, et `Overall`. */
const channels = [];
let current = null;
let overall = null;
/** `-inf` reste une chaîne : `JSON.stringify(-Infinity)` rendrait `null`, qui se lit « non mesuré ». */
const num = (v) => (v === "-inf" ? "-inf" : Number(v));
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
if (channels.length === 0)
  fail(
    `aucune mesure dans la fenêtre demandée (--start ${String(start ?? 0)} au-delà de la fin du fichier ?).`,
  );
const integrated = grab(/^I:\s+(\S+) LUFS/u);
print({
  input,
  stream,
  channels,
  overall,
  loudness: {
    // −70 LUFS est la porte absolue de BS.1770 : ffmpeg l'affiche quand rien ne l'a franchie.
    integratedLufs:
      typeof integrated === "number" && integrated <= -70 ? "-inf" : integrated,
    rangeLu: grab(/^LRA:\s+(\S+) LU/u),
    truePeakDbtp: grab(/^Peak:\s+(\S+) dBFS/u),
  },
});
