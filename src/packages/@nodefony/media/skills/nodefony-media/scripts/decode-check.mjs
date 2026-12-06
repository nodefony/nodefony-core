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
 * @usage    node scripts/decode-check.mjs segment_00042.ts
 * @usage    node scripts/decode-check.mjs entree.ts suite.ts --strict
 * @option   --strict  s'arrête à la première erreur (seuil d'un segment d'entrée)
 * @option   --video   décode la vidéo seule (`-map 0:v:0`)
 * @option   --audio   décode le son seul (`-map 0:a`)
 * @requires ffmpeg dans le PATH
 * @output   JSON par fichier : `ok`, `errors` (message → nombre) ; code de sortie 1 si un fichier échoue
 */
import process from "node:process";
import { fail, parseArgs, print, run } from "./lib/tools.mjs";

const { flags, rest } = parseArgs(process.argv.slice(2));
if (rest.length === 0)
  fail(
    "usage : node scripts/decode-check.mjs <fichier…> [--strict] [--video|--audio]",
  );

const map = flags.video
  ? ["-map", "0:v:0"]
  : flags.audio
    ? ["-map", "0:a"]
    : [];
const strict = flags.strict ? ["-xerror", "-err_detect", "explode"] : [];

const results = rest.map((file) => {
  const r = run("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-v",
    "error",
    ...strict,
    "-i",
    file,
    ...map,
    "-f",
    "null",
    "-",
  ]);
  /** @type {Record<string, number>} */
  const errors = {};
  for (const raw of r.stderr.split(/\r?\n/u)) {
    const line = raw.replace(/ @ 0x[0-9a-f]+\]/giu, "]").trim();
    if (line === "" || line.startsWith("Last message repeated")) continue;
    errors[line] = (errors[line] ?? 0) + 1;
  }
  return {
    file,
    ok: r.status === 0 && Object.keys(errors).length === 0,
    exit: r.status,
    errors,
  };
});
print(results);
process.exitCode = results.every((x) => x.ok) ? 0 : 1;
