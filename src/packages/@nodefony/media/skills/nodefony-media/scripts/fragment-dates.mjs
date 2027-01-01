#!/usr/bin/env node
/**
 * Dates des images d'un direct HLS en fMP4, segment par segment : deux images à
 * la même date, et leur rang dans le segment. Un lecteur natif saccade dessus ;
 * hls.js, servi en TS, n'a rien (le muxeur HLS fMP4 de ffmpeg 9.0.1 donne à la
 * première image d'un segment le décalage d'affichage de la première du flux ;
 * remède : `repairFirstDate`, `@nodefony/media/format`).
 *
 * Lit les boîtes `tfhd`, `tfdt` et `trun` (ISO/IEC 14496-12 §8.8.7, §8.8.12,
 * §8.8.8) sans ffprobe ni décodage : ce que le segment DIT, pas ce qu'un outil
 * en répare. Code de sortie : 1 si une date est en double, 2 pour un mauvais usage.
 *
 * @usage    node scripts/fragment-dates.mjs seg_00001.m4s seg_00002.m4s …
 * @option   --track      numéro de piste de l'image (défaut 1)
 * @option   --timescale  unités par seconde de la piste (défaut 90000)
 * @requires Node 18 ou plus ; ni ffmpeg ni ffprobe
 * @output   texte : le nombre d'images et de dates en double, puis une ligne par date en double (instant, fichier et rang de chaque image) ; code 1 s'il y en a, 2 pour un mauvais usage
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const i = argv.indexOf(name);
  return i < 0 ? fallback : Number(argv.splice(i, 2)[1]);
};
const track = option("--track", 1);
const scale = option("--timescale", 90_000);
if (argv.length === 0 || !(track > 0) || !(scale > 0)) {
  console.error(
    "usage : fragment-dates.mjs <segment.m4s>… [--track n] [--timescale n]",
  );
  process.exit(2);
}

function* boxes(b, from, to) {
  for (let o = from; o + 8 <= to;) {
    const size = b.readUInt32BE(o);
    if (size < 8) return;
    yield {
      type: b.toString("latin1", o + 4, o + 8),
      from: o + 8,
      to: Math.min(o + size, to),
    };
    o += size;
  }
}
const images = [];
for (const file of argv) {
  const b = readFileSync(file);
  let rank = 0;
  for (const moof of boxes(b, 0, b.length)) {
    if (moof.type !== "moof") continue;
    for (const traf of boxes(b, moof.from, moof.to)) {
      if (traf.type !== "traf") continue;
      const inside = [...boxes(b, traf.from, traf.to)];
      const tfhd = inside.find((x) => x.type === "tfhd");
      if (tfhd === undefined || b.readUInt32BE(tfhd.from + 4) !== track)
        continue;
      const flags = b.readUIntBE(tfhd.from + 1, 3);
      const at = tfhd.from + 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0);
      const usual = flags & 8 ? b.readUInt32BE(at) : 0;
      const tfdt = inside.find((x) => x.type === "tfdt");
      let dts = 0;
      if (tfdt !== undefined)
        dts =
          b[tfdt.from] === 1
            ? Number(b.readBigUInt64BE(tfdt.from + 4))
            : b.readUInt32BE(tfdt.from + 4);
      for (const trun of inside.filter((x) => x.type === "trun")) {
        const f = b.readUIntBE(trun.from + 1, 3);
        const count = b.readUInt32BE(trun.from + 4);
        let p = trun.from + 8 + (f & 1 ? 4 : 0) + (f & 4 ? 4 : 0);
        for (let i = 0; i < count; i++) {
          const duration = f & 0x100 ? b.readUInt32BE(p) : usual;
          p += (f & 0x100 ? 4 : 0) + (f & 0x200 ? 4 : 0) + (f & 0x400 ? 4 : 0);
          // Version 0 : décalage non signé ; version 1 : signé (§8.8.8).
          const offset =
            f & 0x800
              ? b[trun.from] === 0
                ? b.readUInt32BE(p)
                : b.readInt32BE(p)
              : 0;
          p += f & 0x800 ? 4 : 0;
          images.push({
            file: basename(file),
            rank: rank++,
            dts,
            pts: dts + offset,
          });
          dts += duration;
        }
      }
    }
  }
}
const byDate = new Map();
for (const i of images) byDate.set(i.pts, [...(byDate.get(i.pts) ?? []), i]);
const twice = [...byDate.values()].filter((l) => l.length > 1);
console.log(images.length + " images, " + twice.length + " dates en double");
for (const l of twice.slice(0, 20))
  console.log(
    "  " +
      (l[0].pts / scale).toFixed(3) +
      " s : " +
      l.map((i) => i.file + " n° " + i.rank).join(", "),
  );
process.exit(twice.length > 0 ? 1 : 0);
