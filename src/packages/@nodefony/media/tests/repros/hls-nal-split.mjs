// Défaut d'hls.js : une unité NAL de type NON SPÉCIFIÉ (H.264, table 7-1), coupée
// entre deux paquets PES, abîme l'unité d'avant et arrête Chrome. La norme demande
// de l'ignorer. Correctif proposé : video-dev/hls.js, demande de fusion n° 8291.
//
//   node tests/repros/hls-nal-split.mjs [dossier]
//
// Fabrique une mire (ffmpeg, x264), change le type d'UNE image B sans référence, et
// écrit chaque cas avec sa liste HLS : original-split, type12-split, type30-whole se
// lisent ; type30-split s'arrête tant que le défaut est là. Les lire par hls.js nu
// (`hlsBare.mts`), pas par l'assistant de la lib : il n'écrit jamais de type 30, il
// met du remplissage (type 12, `format/mpegts.ts`), justement à cause de ce défaut.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
const FFMPEG =
  process.env.NF_FFMPEG_PATH ?? process.env.FFMPEG_PATH ?? "ffmpeg";
const CUT = 200;
const D = join(resolve(process.argv[2] ?? "hls-nal-split"), "/");
mkdirSync(D, { recursive: true });
execFileSync(FFMPEG, [
  "-y",
  "-v",
  "error",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=1440x1080:rate=25",
  "-t",
  "4",
  "-c:v",
  "libx264",
  "-profile:v",
  "high",
  "-pix_fmt",
  "yuv420p",
  "-b:v",
  "4M",
  "-maxrate",
  "4M",
  "-bufsize",
  "4M",
  "-x264-params",
  "tff=1:aud=1:nal-hrd=vbr:pic-struct=1:slices=1:sliced-threads=0:bframes=2:b-pyramid=none:keyint=50:scenecut=0",
  "-bsf:v",
  "h264_mp4toannexb",
  "-f",
  "mpegts",
  D + "src.ts",
]);
const src = readFileSync(D + "src.ts");
const pidOf = (i) => ((src[i + 1] & 31) << 8) | src[i + 2];
const pay = (i) => i + 4 + (src[i + 3] & 32 ? 1 + src[i + 4] : 0);
let pat, pmt, pmtPid, vpid;
const aus = [];
for (let i = 0; i < src.length; i += 188) {
  const p = pidOf(i);
  if (p === 0 && !pat) {
    pat = src.subarray(i, i + 188);
    const q = pay(i) + 1;
    pmtPid = ((src[q + 10] & 31) << 8) | src[q + 11];
  } else if (p === pmtPid && !pmt) {
    pmt = src.subarray(i, i + 188);
    const q = pay(i) + 1;
    const il = ((src[q + 10] & 15) << 8) | src[q + 11];
    vpid = ((src[q + 13 + il] & 31) << 8) | src[q + 14 + il];
  } else if (p === vpid) {
    let q = pay(i);
    if (src[i + 1] & 64) {
      const h = src[q + 8];
      aus.push({ head: Buffer.from(src.subarray(q, q + 9 + h)), d: [] });
      q += 9 + h;
    }
    aus.at(-1)?.d.push(src.subarray(q, i + 188));
  }
}
for (const a of aus) a.es = Buffer.concat(a.d);
const nals = (b) => {
  const r = [];
  for (let j = 2; j < b.length; j++)
    if (b[j] === 1 && !b[j - 1] && !b[j - 2]) r.push(j + 1);
  return r;
};
let victim = -1;
aus.forEach((a, k) => {
  if (victim < 0 && k >= 5)
    for (const n of nals(a.es))
      if (((b) => (b & 31) === 1 && (b & 96) === 0)(a.es[n])) victim = k;
});
const mux = (name, type, split) => {
  const es = aus.map((a) => Buffer.from(a.es));
  if (type !== null)
    for (const n of nals(es[victim]))
      if ((es[victim][n] & 31) === 1) es[victim][n] = type;
  const out = [pat, pmt];
  let cc = 0;
  let carry = Buffer.alloc(0);
  const pes = [];
  es.forEach((e, k) => {
    let body = Buffer.concat([carry, e]);
    carry = Buffer.alloc(0);
    if (split && k === victim) {
      carry = body.subarray(body.length - CUT);
      body = body.subarray(0, body.length - CUT);
    }
    pes.push([aus[k].head, body]);
  });
  pes.forEach(([h, b]) => {
    const head = Buffer.from(h);
    head[4] = head[5] = 0;
    const data = Buffer.concat([head, b]);
    const ts90 = (x) =>
      ((x[0] >> 1) & 7) * 2 ** 30 +
      (x[1] << 22) +
      ((x[2] >> 1) << 15) +
      (x[3] << 7) +
      (x[4] >> 1);
    const dts = ts90(h.subarray(h[7] & 64 ? 14 : 9));
    for (let o = 0; o < data.length;) {
      const first = o === 0;
      let af = first ? 8 : 0;
      const left = data.length - o;
      let room = 184 - af;
      if (left < room) {
        af += room - left;
        room = left;
      }
      const p = Buffer.alloc(188, 255);
      p[0] = 0x47;
      p[1] = (first ? 64 : 0) | (vpid >> 8);
      p[2] = vpid & 255;
      p[3] = (af ? 0x30 : 0x10) | (cc++ & 15);
      if (af) {
        p[4] = af - 1;
        if (af > 1)
          p[5] = first
            ? 0x10 | (nals(b).some((n) => (b[n] & 31) === 5) ? 0x40 : 0)
            : 0;
        if (first) {
          const c = Math.max(0, dts - 9000);
          p[6] = Math.floor(c / 2 ** 25) & 255;
          p[7] = (c >>> 17) & 255;
          p[8] = (c >>> 9) & 255;
          p[9] = (c >>> 1) & 255;
          p[10] = ((c & 1) << 7) | 0x7e;
          p[11] = 0;
        }
      }
      data.copy(p, 4 + af, o, o + room);
      o += room;
      out.push(p);
    }
  });
  writeFileSync(D + name + ".ts", Buffer.concat(out));
  writeFileSync(
    D + name + ".m3u8",
    `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:4.0,\n${name}.ts\n#EXT-X-ENDLIST\n`,
  );
};
console.log(
  "images",
  aus.length,
  "image modifiée",
  victim,
  "NAL",
  nals(aus[victim].es)
    .map((n) => aus[victim].es[n] & 31)
    .join(","),
  "octets",
  aus[victim].es.length,
);
mux("original-split", null, true);
mux("type12-split", 12, true);
mux("type30-whole", 30, false);
mux("type30-split", 30, true);
mux("type24-split", 24, true);
