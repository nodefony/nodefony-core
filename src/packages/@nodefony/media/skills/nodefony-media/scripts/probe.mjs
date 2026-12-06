#!/usr/bin/env node
/**
 * Dit ce qu'un fichier ou un flux média va poser comme problème à un
 * NAVIGATEUR, avant de le servir : pistes son (codec, profil, langue, rôle),
 * vidéo entrelacée, images codées par trame (PAFF), images clés IDR ou non.
 *
 * ffprobe décrit les pistes ; les en-têtes H.264 (SPS, PPS, tranches) sont lus
 * ici, sur le flux extrait par ffmpeg sans décoder (`-c copy`) : la trace
 * d'en-têtes d'ffmpeg (`trace_headers`) abandonne des paquets entiers sur des
 * flux de diffusion réels, et ses comptes deviennent faux.
 *
 * @usage    node scripts/probe.mjs enregistrement.ts
 * @usage    node scripts/probe.mjs https://exemple.test/live/index.m3u8 --frames 500
 * @option   --frames  images vidéo analysées (défaut 250, ≈ 10 s à 25 images/s)
 * @requires ffmpeg et ffprobe dans le PATH
 * @output   JSON : `streams` (une entrée par piste), `video` (comptes H.264), `warnings` (ce qui cassera, et le geste)
 */
import process from "node:process";
import { fail, parseArgs, print, run, runBytes } from "./lib/tools.mjs";

const { flags, rest } = parseArgs(process.argv.slice(2));
const input = rest[0];
if (input === undefined)
  fail("usage : node scripts/probe.mjs <fichier|url> [--frames N]");
const frames = Math.max(1, Number(flags.frames) || 250);

// ── Les pistes, par ffprobe ──
const probe = run("ffprobe", [
  "-v",
  "error",
  "-show_streams",
  "-show_format",
  "-of",
  "json",
  input,
]);
if (probe.status !== 0)
  fail(`ffprobe refuse l'entrée : ${probe.stderr.trim().split("\n")[0]}`);
/** @type {{ streams: Record<string, any>[], format?: Record<string, any> }} */
const info = JSON.parse(probe.stdout);

/**
 * Rôle d'une piste son d'après son code de langue. ISO 639-2 réserve
 * `qaa`–`qtz` à l'usage local ; des diffuseurs y rangent la version originale
 * (`qaa`) et l'audiodescription (`qad`). Convention observée, jamais garantie :
 * en HLS, le signal normatif est `CHARACTERISTICS="public.accessibility.describes-video"`.
 */
const roleOf = (lang) =>
  lang === "qaa"
    ? "original"
    : lang === "qad"
      ? "description"
      : lang
        ? "main"
        : "unknown";

/** @type {string[]} */
const warnings = [];
const streams = info.streams.map((s) => {
  const lang = s.tags?.language ?? null;
  const out = {
    index: s.index,
    type: s.codec_type,
    codec: s.codec_name,
    profile: s.profile ?? null,
  };
  if (s.codec_type === "audio") {
    Object.assign(out, {
      lang,
      role: roleOf(lang),
      sampleRate: Number(s.sample_rate),
      channels: s.channels,
      layout: s.channel_layout ?? null,
    });
    if (/HE-AAC/u.test(s.profile ?? ""))
      warnings.push(
        `piste ${s.index} (${lang ?? "?"}) en ${s.profile} : sa signalisation SBR/PS est souvent implicite, et MSE la refuse (Chrome : bufferAppendError) — ré-encoder en AAC-LC stéréo 48 kHz (voir references/ffmpeg.md).`,
      );
  }
  if (s.codec_type === "video") {
    Object.assign(out, {
      width: s.width,
      height: s.height,
      fps: s.avg_frame_rate,
      fieldOrder: s.field_order ?? "unknown",
    });
    if (s.field_order && s.field_order !== "progressive")
      warnings.push(
        `vidéo entrelacée (${s.field_order}) : les navigateurs l'affichent TISSÉE, tout ce qui bouge se dédouble — désentrelacer au serveur (ffmpeg bwdif/yadif, si l'on ré-encode) ou au client (GPU). Voir references/video.md.`,
      );
  }
  return out;
});

// ── Les en-têtes H.264, lus ici ──
/** Lecteur de bits d'un NAL, qui saute les octets d'échappement `00 00 03`. */
class Bits {
  constructor(data) {
    this.d = data;
    this.byte = 1; // après l'en-tête du NAL
    this.bit = 0;
    this.zeros = 0;
  }
  u1() {
    if (this.byte >= this.d.length) throw new RangeError("fin du NAL");
    const v = (this.d[this.byte] >> (7 - this.bit)) & 1;
    if (++this.bit === 8) {
      this.bit = 0;
      this.zeros = this.d[this.byte] === 0 ? this.zeros + 1 : 0;
      this.byte++;
      if (this.zeros >= 2 && this.d[this.byte] === 3) {
        this.byte++;
        this.zeros = 0;
      }
    }
    return v;
  }
  u(n) {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + this.u1();
    return v;
  }
  ue() {
    let z = 0;
    while (this.u1() === 0) if (++z > 31) throw new RangeError("ue(v)");
    return 2 ** z - 1 + this.u(z);
  }
  se() {
    const k = this.ue();
    return k % 2 === 1 ? (k + 1) / 2 : -k / 2;
  }
}
const HIGH = new Set([
  100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135,
]);
const skipScaling = (r, size) => {
  let last = 8;
  let next = 8;
  for (let j = 0; j < size; j++) {
    if (next !== 0) next = (last + r.se() + 256) % 256;
    last = next === 0 ? last : next;
  }
};
/** SPS (ISO/IEC 14496-10 §7.3.2.1.1), jusqu'à `frame_mbs_only_flag`. */
const readSps = (nal) => {
  const r = new Bits(nal);
  const profile = r.u(8);
  r.u(16);
  const id = r.ue();
  let separate = false;
  if (HIGH.has(profile)) {
    const chroma = r.ue();
    if (chroma === 3) separate = r.u1() === 1;
    r.ue();
    r.ue();
    r.u1();
    if (r.u1() === 1)
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++)
        if (r.u1() === 1) skipScaling(r, i < 6 ? 16 : 64);
  }
  const frameNumBits = r.ue() + 4;
  const pocType = r.ue();
  if (pocType === 0) r.ue();
  else if (pocType === 1) {
    r.u1();
    r.se();
    r.se();
    const n = r.ue();
    for (let i = 0; i < n; i++) r.se();
  }
  r.ue();
  r.u1();
  r.ue();
  r.ue();
  return { id, separate, frameNumBits, frameMbsOnly: r.u1() === 1 };
};
/** PPS (§7.3.2.2) : seuls ses deux identifiants servent ici. */
const readPps = (nal) => {
  const r = new Bits(nal);
  return { id: r.ue(), spsId: r.ue() };
};

const video = info.streams.find((s) => s.codec_type === "video");
/** @type {Record<string, unknown> | null} */
let videoReport = null;
if (video?.codec_name === "h264") {
  const es = runBytes("ffmpeg", [
    "-v",
    "quiet",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-c",
    "copy",
    "-bsf:v",
    "h264_mp4toannexb",
    "-frames:v",
    String(frames),
    "-f",
    "h264",
    "pipe:1",
  ]);
  /** Les NAL d'un flux Annex B (préfixes `00 00 01` / `00 00 00 01`). */
  const nals = [];
  let start = -1;
  for (let i = 0; i + 2 < es.length; i++) {
    if (es[i] === 0 && es[i + 1] === 0 && es[i + 2] === 1) {
      if (start >= 0) {
        let end = i;
        while (end > start && es[end - 1] === 0) end--;
        nals.push(es.subarray(start, end));
      }
      start = i + 3;
      i += 2;
    }
  }
  if (start >= 0 && start < es.length) nals.push(es.subarray(start));

  const sps = new Map();
  const pps = new Map();
  const counts = {
    pictures: 0,
    idr: 0,
    iNonIdr: 0,
    fieldPictures: 0,
    beforeParams: 0,
    unreadable: 0,
  };
  let frameMbsOnly = null;
  /** Distance, en images, entre deux images I successives. */
  const gaps = [];
  let lastI = -1;
  for (const nal of nals) {
    const type = nal[0] & 0x1f;
    try {
      if (type === 7) {
        const s = readSps(nal);
        sps.set(s.id, s);
        frameMbsOnly = s.frameMbsOnly;
      } else if (type === 8) {
        const p = readPps(nal);
        pps.set(p.id, p);
      } else if (type === 1 || type === 5) {
        const r = new Bits(nal);
        if (r.ue() !== 0) continue; // tranche suivante d'une même image
        const sliceType = r.ue() % 5;
        const p = pps.get(r.ue());
        const s = p && sps.get(p.spsId);
        counts.pictures++;
        if (!s) {
          // Avant le premier SPS/PPS (flux ouvert en cours de route) : rien à lire.
          if (pps.size === 0) counts.beforeParams++;
          else counts.unreadable++;
          continue;
        }
        if (s.separate) r.u(2);
        r.u(s.frameNumBits);
        if (!s.frameMbsOnly && r.u1() === 1) counts.fieldPictures++;
        if (type === 5) counts.idr++;
        else if (sliceType === 2 || sliceType === 4) counts.iNonIdr++;
        if (type === 5 || sliceType === 2 || sliceType === 4) {
          if (lastI >= 0) gaps.push(counts.pictures - lastI);
          lastI = counts.pictures;
        }
      }
    } catch {
      counts.unreadable++;
    }
  }
  gaps.sort((a, b) => a - b);
  videoReport = {
    ...counts,
    frameMbsOnly,
    iInterval:
      gaps.length === 0
        ? null
        : {
            min: gaps[0],
            median: gaps[gaps.length >> 1],
            max: gaps[gaps.length - 1],
          },
  };
  if (counts.pictures > 0 && counts.idr === 0)
    warnings.push(
      "aucune image IDR dans l'échantillon (images clés I non-IDR seulement) : le lecteur HLS natif d'Apple n'affiche rien en segments TS — servir du MP4 fragmenté (init + segments), ne pas annoncer EXT-X-INDEPENDENT-SEGMENTS, et attendre des refus de décodage au déplacement dans Chrome (references/video.md).",
    );
  if (counts.fieldPictures > 0)
    warnings.push(
      `${counts.fieldPictures} image(s) codée(s) par TRAME (PAFF) : remuxées en MP4 fragmenté, chaque trame devient un échantillon, que les lecteurs MSE refusent — garder le TS, ou réassembler les deux trames d'une image en un échantillon (references/video.md).`,
    );
  if (counts.unreadable > 0)
    warnings.push(
      `${counts.unreadable} image(s) dont l'en-tête ne se lit pas (SPS illisible ou PPS inconnu) : passer le fichier à scripts/decode-check.mjs — si ffmpeg s'en plaint aussi (« non-existing PPS », « sps_id out of range »), le navigateur ne décodera pas ces images.`,
    );
  if (counts.beforeParams > 0)
    warnings.push(
      `${counts.beforeParams} image(s) avant le premier SPS/PPS : le flux s'ouvre en cours de route — un segment qui commence ainsi ne se décode pas seul (répéter SPS/PPS à chaque image clé : \`-bsf:v dump_extra=freq=keyframe\`).`,
    );
} else if (video) {
  videoReport = {
    skipped: `codec ${video.codec_name} : seul H.264 est analysé ici`,
  };
}

print({
  input,
  format: info.format?.format_name ?? null,
  streams,
  video: videoReport,
  warnings,
});
