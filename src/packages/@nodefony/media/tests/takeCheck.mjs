#!/usr/bin/env node
// Relit une prise de la console (MP4 fragmenté) et dit ce qu'elle contient
// VRAIMENT, sans se fier à ce que la page a compté :
//  - image : nombre, continuité (chaque image dure jusqu'à la suivante),
//    durées les plus fréquentes, images par 5 s et plus longue de chaque
//    tranche ; les coupures (CUT) repérées par changement de plan ;
//  - son : paquets, trous, fin du son contre fin de l'image ;
//  - claps (--claps <de>,<durée> en s) : chaque attaque du son, et le
//    mouvement de l'image autour d'elle (écart moyen entre deux images, en
//    64 × 36 gris) : les mains se rejoignent à la fin du pic de mouvement.
//
//   node frontend/src/tests/takeCheck.mjs prise.mp4 --claps 47,11
//   node frontend/src/tests/takeCheck.mjs https://…/enregistrements/<prise>/
//   (l'adresse du dossier d'une prise HLS : index.m3u8, init.mp4 et ses segments)
//   options : --threshold <0..1> (seuil des claps, 0.03), --cut <seuil scdet> (20)
// Il faut ffmpeg et ffprobe.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    claps: { type: "string" },
    threshold: { type: "string", default: "0.03" },
    cut: { type: "string", default: "20" },
  },
});
const what = positionals[0];
if (what === undefined) {
  console.error(
    "usage : takeCheck.mjs <fichier.mp4 | adresse du dossier de la prise> [--claps de,durée]",
  );
  process.exit(2);
}
const run = (cmd, args) =>
  execFileSync(cmd, args, {
    maxBuffer: 1 << 30,
    stdio: ["ignore", "pipe", "ignore"],
  });

// La prise : un fichier, ou rapatriée du serveur (index.m3u8 + segments).
let mp4 = what;
if (!existsSync(what)) {
  if (!/^https?:/u.test(what)) throw new Error(`introuvable : ${what}`);
  // Un certificat de développement, fait maison.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const base = what.endsWith("/") ? what : `${what}/`;
  // Un segment à la fois, trois essais : le serveur relaie le disque, une
  // rafale de demandes lui fait rendre des 502.
  const get = async (f) => {
    for (let i = 0; ; i++) {
      const r = await fetch(base + f);
      if (r.ok) return new Uint8Array(await r.arrayBuffer());
      if (i === 2) throw new Error(`${f} : ${r.status}`);
      await new Promise((ok) => setTimeout(ok, 500));
    }
  };
  const list = new TextDecoder().decode(await get("index.m3u8"));
  const segs = list.split("\n").filter((l) => l.endsWith(".m4s"));
  const parts = [];
  for (const f of ["init.mp4", ...segs]) parts.push(await get(f));
  const dir = mkdtempSync(path.join(os.tmpdir(), "prise-"));
  mp4 = path.join(dir, "take.mp4");
  writeFileSync(mp4, Buffer.concat(parts));
  console.log(`rapatriée : ${mp4} (${segs.length} segments)`);
}

const packets = (stream) =>
  run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    stream,
    "-show_entries",
    "packet=pts_time,duration_time",
    "-of",
    "csv=p=0",
    mp4,
  ])
    .toString()
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split(",").map(Number))
    .toSorted((a, b) => a[0] - b[0]);
const breaks = (p, tol) => {
  let n = 0;
  for (let i = 1; i < p.length; i++)
    if (Math.abs(p[i - 1][0] + p[i - 1][1] - p[i][0]) > tol) n++;
  return n;
};

const v = packets("v:0");
const a = packets("a:0");
const vEnd = v.at(-1)[0] + v.at(-1)[1];
const aEnd = a.length > 0 ? a.at(-1)[0] + a.at(-1)[1] : NaN;
const hist = new Map();
for (const [, d] of v)
  hist.set(Math.round(d * 1000), (hist.get(Math.round(d * 1000)) ?? 0) + 1);
console.log(
  `image : ${v.length} images, ${vEnd.toFixed(3)} s, ruptures de continuité ${breaks(v, 0.002)}`,
);
console.log(
  "  durées (ms × n) : " +
    [...hist]
      .toSorted((x, y) => y[1] - x[1])
      .slice(0, 10)
      .map(([d, n]) => `${d}×${n}`)
      .join(" "),
);
const tranches = [];
for (let t = 0; t < vEnd; t += 5) {
  const s = v.filter(([p]) => p >= t && p < t + 5);
  tranches.push(
    `${t}s:${s.length}/${Math.round(Math.max(0, ...s.map(([, d]) => d)) * 1000)}ms`,
  );
}
console.log("  par 5 s (images/plus longue) : " + tranches.join(" "));
console.log(
  `son : ${a.length} paquets, trous ${breaks(a, 0.001)}, fin ${aEnd.toFixed(3)} s (image ${((vEnd - aEnd) * 1000).toFixed(0)} ms)`,
);

// Les coupures : changement de plan (ffmpeg scdet).
const sc = spawnSync(
  "ffmpeg",
  [
    "-hide_banner",
    "-i",
    mp4,
    "-an",
    "-sn",
    "-vf",
    `scdet=threshold=${opt.cut},metadata=print`,
    "-f",
    "null",
    "-",
  ],
  { maxBuffer: 1 << 28, encoding: "utf8" },
).stderr;
const cuts = [...sc.matchAll(/scd\.time=([\d.]+)/g)].map((m) => Number(m[1]));
console.log(
  `coupures repérées : ${cuts.length}${cuts.length > 0 ? " — " + cuts.map((c) => c.toFixed(2)).join(" ") : ""}`,
);

// Les claps.
if (opt.claps !== undefined) {
  const [from, len] = opt.claps.split(",").map(Number);
  const pcm = run("ffmpeg", [
    "-v",
    "error",
    "-ss",
    String(from),
    "-t",
    String(len),
    "-i",
    mp4,
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-ar",
    "48000",
    "-f",
    "f32le",
    "-",
  ]);
  const s = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
  const W = 240;
  const env = [];
  for (let i = 0; i + W <= s.length; i += W) {
    let m = 0;
    for (let j = 0; j < W; j++) m = Math.max(m, Math.abs(s[i + j]));
    env.push(m);
  }
  const onsets = [];
  for (let k = 5; k < env.length; k++) {
    if (
      env[k] > Number(opt.threshold) &&
      env[k] > 3 * Math.max(...env.slice(k - 5, k))
    ) {
      let i0 = k * W;
      for (let j = k * W; j < k * W + W; j++)
        if (Math.abs(s[j]) > 0.5 * env[k]) {
          i0 = j;
          break;
        }
      onsets.push(from + i0 / 48000);
      k += 20;
    }
  }
  const raw = run("ffmpeg", [
    "-v",
    "error",
    "-ss",
    String(from),
    "-t",
    String(len),
    "-i",
    mp4,
    "-map",
    "0:v:0",
    "-vf",
    "scale=64:36,format=gray",
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    "-",
  ]);
  const N = 64 * 36;
  const times = v.map(([p]) => p).filter((p) => p >= from - 0.0005);
  const motion = [];
  for (let i = N; i + N <= raw.length; i += N) {
    let d = 0;
    for (let j = 0; j < N; j++) d += Math.abs(raw[i + j] - raw[i - N + j]);
    motion.push([times[i / N], d / N]);
  }
  console.log(
    `claps : ${onsets.length} (mouvement : écart en ms au son : valeur)`,
  );
  for (const o of onsets) {
    const near = motion.filter(([t]) => t > o - 0.2 && t < o + 0.2);
    const peak = near.reduce((b, x) => (x[1] > b[1] ? x : b), [o, -1]);
    console.log(
      `  ${o.toFixed(3)} s : pic ${Math.round((peak[0] - o) * 1000)} ms | ` +
        near
          .map(([t, m]) => `${Math.round((t - o) * 1000)}:${m.toFixed(1)}`)
          .join(" "),
    );
  }
}
