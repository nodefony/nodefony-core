#!/usr/bin/env node
/**
 * Décode un fichier ou des segments ENTIERS et dit si le décodeur s'en plaint
 * — la question que pose un navigateur, qui refuse en bloc ce qu'ffmpeg
 * signale (Chrome : `PIPELINE_ERROR_DECODE`, hls.js : `fragParsingError`).
 *
 * Les erreurs sont regroupées par message (l'adresse mémoire du décodeur
 * retirée) et comptées : une erreur répétée cent fois tient sur une ligne.
 * `--strict` arrête au premier défaut (`-xerror`, `-err_detect explode`) :
 * c'est le seuil à viser pour un segment d'entrée (le premier qu'un lecteur
 * charge après un déplacement).
 *
 * À juger sur un SEGMENT tel qu'il sera servi : une capture coupée en cours
 * de flux se plaint toujours à son début (images avant le premier SPS/PPS,
 * trame audio tronquée), sans que la source soit fautive. `--audio` et
 * `--video` écartent les plaintes de l'autre piste (comptées dans
 * `ignored`) : ffmpeg sonde toutes les pistes à l'ouverture, même celles
 * qu'il ne décode pas.
 *
 * @usage    node scripts/decode-check.mjs segment_00042.ts
 * @usage    node scripts/decode-check.mjs entree.ts suite.ts --strict
 * @usage    node scripts/decode-check.mjs seg_00042.m4s --init init.mp4
 * @usage    node scripts/decode-check.mjs https://exemple.test/live/index.m3u8 --duration 10
 * @option   --strict    s'arrête à la première erreur (seuil d'un segment d'entrée)
 * @option   --video     décode la vidéo seule (`-map 0:v:0`)
 * @option   --audio     décode le son seul (`-map 0:a`)
 * @option   --init      segment d'initialisation d'un MP4 fragmenté (`init.mp4`), lu devant chaque fichier
 * @option   --duration  ne décode que les N premières secondes (indispensable sur un direct)
 * @option   --timeout   délai accordé à ffmpeg par fichier, en secondes (défaut 120)
 * @env      NF_FFMPEG_PATH   chemin d'ffmpeg s'il n'est pas dans le PATH (à défaut : FFMPEG_PATH)
 * @env      NF_FFPROBE_PATH  chemin d'ffprobe s'il n'est pas dans le PATH (à défaut : FFPROBE_PATH)
 * @requires ffmpeg et ffprobe (PATH, ou variables ci-dessus)
 * @output   JSON par fichier : `ok`, `exit`, `errors` (message → nombre), `ignored`, `hints` ; code 1 si un fichier échoue, 2 si l'usage ou l'outil est en cause
 */
import { readFileSync } from "node:fs";
import process from "node:process";
import {
  DEFAULT_TIMEOUT_S,
  fail,
  isUrl,
  needInput,
  numberFlag,
  parseArgs,
  print,
  run,
} from "./lib/tools.mjs";

const USAGE =
  "node scripts/decode-check.mjs <fichier|url…> [--strict] [--video|--audio] [--init init.mp4] [--duration s] [--timeout s]";
const { flags, rest } = parseArgs(process.argv.slice(2), {
  valued: ["init", "duration", "timeout"],
  flags: ["strict", "video", "audio"],
  usage: USAGE,
});
if (rest.length === 0) fail(`usage : ${USAGE}`);
if (flags.video && flags.audio)
  fail("--video et --audio s'excluent : sans option, tout est décodé.");
for (const file of rest) needInput(file);
const duration = numberFlag(flags, "duration", null, 0.1);
const timeoutS = numberFlag(flags, "timeout", DEFAULT_TIMEOUT_S, 1);
/** @type {Uint8Array | null} */
let init = null;
if (typeof flags.init === "string") {
  if (isUrl(flags.init)) fail("--init attend un fichier local.");
  needInput(flags.init);
  init = readFileSync(flags.init);
}

const wanted = flags.video ? "video" : flags.audio ? "audio" : null;
const map = flags.video
  ? ["-map", "0:v:0"]
  : flags.audio
    ? ["-map", "0:a"]
    : [];
const strict = flags.strict ? ["-xerror", "-err_detect", "explode"] : [];
const limit = duration === null ? [] : ["-t", String(duration)];

/** Suites mécaniques d'une première erreur : elles n'apprennent rien de plus. */
const NOISE =
  /Task finished with error code|Terminating thread with return code|Could not open encoder before EOF|Nothing was written into output file|^Error (opening|parsing) |^To ignore this|^Failed to set value/u;

/** Ce qu'un message connu veut dire, et le geste. */
const HINTS = [
  [
    /moov atom not found|no tfhd was found|trun track id unknown/u,
    "segment MP4 fragmenté lu sans son segment d'initialisation : relancer avec --init init.mp4 (ou vérifier le manifeste, qui les lie par EXT-X-MAP).",
  ],
  [
    /non-existing PPS|sps_id \d+ out of range/u,
    "images sans SPS/PPS valides devant elles : ce fichier ne se décode pas seul depuis son début — scripts/probe.mjs dit combien d'images et pourquoi.",
  ],
  [
    /matches no streams/u,
    "aucune piste de ce type dans le fichier : retirer --video / --audio.",
  ],
  [
    /No such file or directory|Connection refused|Server returned|HTTP error/u,
    "l'entrée n'a pas pu être ouverte : ce n'est pas un défaut de décodage.",
  ],
];

/** Les codecs de l'autre type de piste : leurs plaintes sont écartées sous `--audio` / `--video`. */
function foreignCodecs(file) {
  if (wanted === null || init !== null) return new Set();
  const r = run(
    "ffprobe",
    [
      "-v",
      "quiet",
      "-show_entries",
      "stream=codec_name,codec_type",
      "-of",
      "json",
      file,
    ],
    { timeoutS },
  );
  try {
    /** @type {{ codec_name?: string, codec_type?: string }[]} */
    const streams = JSON.parse(r.stdout).streams ?? [];
    const mine = new Set(
      streams.filter((s) => s.codec_type === wanted).map((s) => s.codec_name),
    );
    return new Set(
      streams
        .filter((s) => s.codec_type !== wanted && !mine.has(s.codec_name))
        .map((s) => s.codec_name),
    );
  } catch {
    return new Set();
  }
}

const results = rest.map((file) => {
  const foreign = foreignCodecs(file);
  // Un segment fMP4 ne se lit qu'après son init : les deux sont donnés à
  // ffmpeg bout à bout, par son entrée standard (aucun fichier temporaire).
  const piped =
    init === null
      ? null
      : isUrl(file)
        ? fail("--init attend des segments locaux.")
        : Buffer.concat([init, readFileSync(file)]);
  const r = run(
    "ffmpeg",
    [
      "-hide_banner",
      ...(piped === null ? ["-nostdin"] : []),
      "-v",
      "repeat+error", // `repeat` : pas de « Last message repeated », chaque erreur a sa ligne
      ...strict,
      "-i",
      piped === null ? file : "pipe:0",
      ...limit,
      ...map,
      // L'horloge du fichier, telle quelle : sans ces deux options, la sortie
      // `null` range les images sur la cadence estimée du flux, et deux images
      // plus proches qu'un pas (fichier à cadence variable : prise de console,
      // image tenue) donnent « non monotonically increasing dts » sans défaut
      // dans le fichier (mesuré sur des prises REC MP4, le 2026-12-12).
      "-fps_mode",
      "passthrough",
      "-enc_time_base:v",
      "demux",
      "-f",
      "null",
      "-",
    ],
    { timeoutS, input: piped ?? undefined },
  );
  /** @type {Record<string, number>} */
  const errors = {};
  let ignored = 0;
  for (const raw of r.stderr.split(/\r?\n/u)) {
    const line = raw.replace(/ @ 0x[0-9a-f]+\]/giu, "]").trim();
    if (line === "") continue;
    const tag = /^\[([a-z0-9_]+)\]/u.exec(line)?.[1];
    if (tag !== undefined && foreign.has(tag)) {
      ignored++;
      continue;
    }
    if (NOISE.test(line)) continue;
    errors[line] = (errors[line] ?? 0) + 1;
  }
  // ffmpeg a échoué sans autre message que ses suites mécaniques : le dire.
  if (r.status !== 0 && Object.keys(errors).length === 0)
    errors[
      r.stderr.trim().split(/\r?\n/u).pop() ||
        `ffmpeg a rendu le code ${r.status}`
    ] = 1;
  return {
    file,
    ok: r.status === 0 && Object.keys(errors).length === 0,
    exit: r.status,
    errors,
    ignored,
    hints: HINTS.filter(([re]) =>
      Object.keys(errors).some((e) => re.test(e)),
    ).map(([, hint]) => hint),
  };
});
print(results);
process.exitCode = results.every((x) => x.ok) ? 0 : 1;
