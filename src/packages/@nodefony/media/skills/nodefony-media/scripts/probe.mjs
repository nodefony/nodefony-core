#!/usr/bin/env node
/**
 * Dit ce qu'un fichier ou un flux média va poser comme problème à un
 * NAVIGATEUR, avant de le servir : pistes son (codec, profil, langue, rôle),
 * codecs qu'aucun navigateur ne garantit, vidéo entrelacée, images codées par
 * trame (PAFF), images clés IDR ou non, paramètres SPS/PPS absents du début,
 * écart de départ entre le son et l'image.
 *
 * ffprobe décrit les pistes ; les en-têtes H.264 (SPS, PPS, tranches) sont lus
 * ici, sur le flux extrait par ffmpeg sans décoder (`-c copy`) : un décodeur
 * qui bute sur un flux de diffusion ne dit pas POURQUOI (« non-existing PPS »),
 * et sa trace d'en-têtes (`trace_headers`) est trop longue pour être lue.
 *
 * Les comptes portent sur l'ÉCHANTILLON (`--frames`), pas sur le fichier
 * entier. `pictures` compte les images CODÉES : en PAFF, deux par image
 * affichée. Les rôles suivent le vocabulaire de la lib (`TrackRole`) :
 * `description` et `original` viennent de la disposition de la piste, sinon
 * des codes de langue d'usage local `qad` et `qaa` (convention de
 * diffuseurs, jamais garantie) ; tout le reste est `main`.
 *
 * @usage    node scripts/probe.mjs enregistrement.ts
 * @usage    node scripts/probe.mjs https://exemple.test/live/index.m3u8 --frames 500
 * @option   --frames   images vidéo analysées (défaut 250, ≈ 10 s à 25 images/s)
 * @option   --timeout  délai accordé à ffprobe puis à ffmpeg, en secondes (défaut 120)
 * @env      NF_FFMPEG_PATH   chemin d'ffmpeg s'il n'est pas dans le PATH (à défaut : FFMPEG_PATH)
 * @env      NF_FFPROBE_PATH  chemin d'ffprobe s'il n'est pas dans le PATH (à défaut : FFPROBE_PATH)
 * @requires ffmpeg et ffprobe (PATH, ou variables ci-dessus)
 * @output   JSON : `streams` (une entrée par piste), `video` (comptes H.264 de l'échantillon), `warnings` (ce qui cassera, et le geste) ; code 2 si l'entrée ou l'outil manque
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

const USAGE = "node scripts/probe.mjs <fichier|url> [--frames N] [--timeout s]";
const { flags, rest } = parseArgs(process.argv.slice(2), {
  valued: ["frames", "timeout"],
  usage: USAGE,
});
const input = rest[0];
if (input === undefined) fail(`usage : ${USAGE}`);
needInput(input);
const frames = Math.round(numberFlag(flags, "frames", 250, 1));
const timeoutS = numberFlag(flags, "timeout", DEFAULT_TIMEOUT_S, 1);

// ── Les pistes, par ffprobe ──
const probe = run(
  "ffprobe",
  ["-v", "error", "-show_streams", "-show_format", "-of", "json", input],
  { timeoutS },
);
/** @type {{ streams?: Record<string, any>[], format?: Record<string, any> }} */
let info = {};
try {
  info = JSON.parse(probe.stdout);
} catch {
  // Sortie vide ou tronquée : traité comme un refus, ci-dessous.
}
// ffprobe écrit aussi sur sa sortie d'erreur les plaintes du DÉCODEUR
// (« non-existing PPS ») : seule l'absence de pistes est un refus.
if (
  probe.status !== 0 ||
  !Array.isArray(info.streams) ||
  info.streams.length === 0
)
  fail(
    `ffprobe ne lit aucune piste dans ${input} : ${probe.stderr.trim().split(/\r?\n/u).pop() || "entrée vide ou format inconnu"}${/\.m4s(\?|$)/iu.test(input) ? " — un segment MP4 fragmenté ne se lit pas sans son init : sonder le manifeste (.m3u8)." : ""}`,
  );
const all = info.streams;

/**
 * Rôle d'une piste son. La disposition de la piste fait foi quand le
 * conteneur la porte ; sinon le code de langue : ISO 639-2 réserve
 * `qaa`–`qtz` à l'usage local, et des diffuseurs y rangent la version
 * originale (`qaa`) et l'audiodescription (`qad`). Convention observée,
 * jamais garantie : en HLS, le signal normatif est
 * `CHARACTERISTICS="public.accessibility.describes-video"`.
 */
const roleOf = (lang, disposition = {}) =>
  disposition.visual_impaired === 1 || disposition.descriptions === 1
    ? "description"
    : disposition.original === 1
      ? "original"
      : lang === "qad"
        ? "description"
        : lang === "qaa"
          ? "original"
          : "main";

/** Ce que tout navigateur courant décode ; le reste se vérifie avant de servir. */
const SAFE_AUDIO = new Set(["aac", "mp3", "opus", "flac", "vorbis"]);
const SAFE_VIDEO = new Set(["h264", "vp8", "vp9", "av1"]);
const startOf = (s) => {
  const t = Number(s.start_time);
  return Number.isFinite(t) ? t : null;
};

/** @type {string[]} */
const warnings = [];
const streams = all.map((s) => {
  const lang = s.tags?.language ?? null;
  const out = {
    index: s.index,
    type: s.codec_type,
    codec: s.codec_name,
    profile: s.profile ?? null,
    startTime: startOf(s),
  };
  if (s.codec_type === "audio") {
    Object.assign(out, {
      lang,
      role: roleOf(lang, s.disposition),
      sampleRate: Number(s.sample_rate),
      channels: s.channels,
      layout: s.channel_layout ?? null,
    });
    if (/HE-AAC/u.test(s.profile ?? ""))
      warnings.push(
        `piste ${s.index} (${lang ?? "?"}) en ${s.profile} : remuxée en fMP4, un lecteur MSE peut la refuser dès le premier segment (hls.js : bufferAppendError ; signalisation SBR/PS implicite, courante en diffusion) — ré-encoder en AAC-LC stéréo 48 kHz (references/ffmpeg.md § 1). En TS, hls.js la lit, mais le premier segment d'un direct neuf peut le bloquer sans erreur fatale (references/video.md).`,
      );
    else if (!SAFE_AUDIO.has(s.codec_name))
      warnings.push(
        `piste ${s.index} (${lang ?? "?"}) en ${s.codec_name} : aucun navigateur ne garantit ce codec — vérifier MediaSource.isTypeSupported() sur les navigateurs visés, sinon ré-encoder en AAC-LC (references/ffmpeg.md § 1).`,
      );
  }
  if (s.codec_type === "video") {
    Object.assign(out, {
      width: s.width,
      height: s.height,
      fps: s.avg_frame_rate,
      fieldOrder: s.field_order ?? "unknown",
    });
    if (!SAFE_VIDEO.has(s.codec_name))
      warnings.push(
        `vidéo en ${s.codec_name} : aucun navigateur ne garantit ce codec — vérifier MediaSource.isTypeSupported() sur les navigateurs visés, sinon ré-encoder en H.264.`,
      );
    if (
      s.field_order &&
      s.field_order !== "progressive" &&
      s.field_order !== "unknown"
    )
      warnings.push(
        `vidéo entrelacée (${s.field_order}) : les navigateurs l'affichent TISSÉE, tout ce qui bouge se dédouble — désentrelacer au serveur (ffmpeg bwdif/yadif, si l'on ré-encode) ou au client (GPU). Voir references/video.md.`,
      );
  }
  return out;
});

// ── Écart de départ entre le son et l'image ──
const firstVideo = all.find((s) => s.codec_type === "video");
const firstAudio = all.find((s) => s.codec_type === "audio");
const vStart = firstVideo ? startOf(firstVideo) : null;
const aStart = firstAudio ? startOf(firstAudio) : null;
const startGap =
  vStart === null || aStart === null
    ? null
    : Math.round((vStart - aStart) * 1000) / 1000;
if (startGap !== null && Math.abs(startGap) > 0.2)
  warnings.push(
    `le son et l'image ne commencent pas ensemble (image − son = ${startGap} s) : sans conséquence tant que les horodatages sont gardés (TS), mais un remux qui recale chaque piste à zéro (le fMP4 d'ffmpeg) en fait un décalage son/image de cette durée (references/ffmpeg.md § 1).`,
  );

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
  return { profile, id, separate, frameNumBits, frameMbsOnly: r.u1() === 1 };
};
/** PPS (§7.3.2.2) : seuls ses deux identifiants servent ici. */
const readPps = (nal) => {
  const r = new Bits(nal);
  return { id: r.ue(), spsId: r.ue() };
};

const video = firstVideo;
/** Profils H.264 existants : sert à reconnaître un SPS rangé sous un autre type de NAL. */
const PROFILES = new Set([66, 77, 88, ...HIGH]);
/** @type {Record<string, unknown> | null} */
let videoReport = null;
if (video?.codec_name === "h264") {
  const extract = run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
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
    ],
    { bytes: true, timeoutS },
  );
  /** @type {Uint8Array} */
  const es = extract.stdout;
  if (es.length === 0)
    warnings.push(
      `flux vidéo non extrait (ffmpeg, code ${extract.status}) : ${extract.stderr.trim().split(/\r?\n/u).pop() || "aucune sortie"} — les comptes H.264 ci-dessous sont vides, pas rassurants.`,
    );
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
    spsCount: 0,
    ppsCount: 0,
    misTypedSps: 0,
  };
  let frameMbsOnly = null;
  /** Distance, en images codées, entre deux images I successives. */
  const gaps = [];
  let lastI = -1;
  for (const nal of nals) {
    if (nal.length === 0) continue;
    const type = nal[0] & 0x1f;
    try {
      if (type === 7) {
        const s = readSps(nal);
        sps.set(s.id, s);
        frameMbsOnly = s.frameMbsOnly;
        counts.spsCount++;
      } else if (type === 8) {
        const p = readPps(nal);
        pps.set(p.id, p);
        counts.ppsCount++;
      } else if (type === 12 && nal.length > 4 && nal[1] !== 0xff) {
        // Un NAL de remplissage ne contient que des octets 0xFF (§7.3.2.7).
        // Autre chose qui se lit comme un SPS en est un, rangé sous le
        // mauvais type : un décodeur conforme l'ignore.
        const s = readSps(nal);
        if (PROFILES.has(s.profile) && s.id < 32) counts.misTypedSps++;
      } else if (type === 1 || type === 5) {
        const r = new Bits(nal);
        if (r.ue() !== 0) continue; // tranche suivante d'une même image
        const sliceType = r.ue() % 5;
        const p = pps.get(r.ue());
        const s = p && sps.get(p.spsId);
        counts.pictures++;
        // Le type d'image se lit sans SPS : il compte même avant les paramètres.
        const intra = type === 5 || sliceType === 2 || sliceType === 4;
        if (type === 5) counts.idr++;
        else if (intra) counts.iNonIdr++;
        if (intra) {
          if (lastI >= 0) gaps.push(counts.pictures - lastI);
          lastI = counts.pictures;
        }
        if (!s) {
          // Aucun SPS (ou aucun PPS) encore reçu : le flux s'ouvre en cours
          // de route. Sinon, la tranche cite un jeu de paramètres inconnu.
          if (sps.size === 0 || pps.size === 0) counts.beforeParams++;
          else counts.unreadable++;
          continue;
        }
        if (s.separate) r.u(2);
        r.u(s.frameNumBits);
        if (!s.frameMbsOnly && r.u1() === 1) counts.fieldPictures++;
      }
    } catch {
      if (type === 1 || type === 5) counts.unreadable++;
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
      "aucune image IDR dans l'échantillon (images clés I non-IDR seulement) : le lecteur HLS natif d'Apple n'affiche rien en segments TS — servir du MP4 fragmenté (init + segments), ne pas annoncer EXT-X-INDEPENDENT-SEGMENTS, et attendre des refus de décodage au déplacement dans un lecteur MSE (references/video.md).",
    );
  if (counts.fieldPictures > 0)
    warnings.push(
      `${counts.fieldPictures} image(s) codée(s) par TRAME (PAFF) : remuxées en MP4 fragmenté, chaque trame devient un échantillon, que les lecteurs MSE refusent — garder le TS, ou réassembler les deux trames d'une image en un échantillon (references/video.md).`,
    );
  if (counts.misTypedSps > 0)
    warnings.push(
      `${counts.misTypedSps} SPS rangé(s) sous un NAL de type 12 (remplissage) au lieu du type 7 : un décodeur conforme les ignore (ffmpeg : « sps_id out of range », « non-existing PPS »). C'est un défaut de la SOURCE : l'échantillon ne compte que ${counts.spsCount} vrai(s) SPS (type 7), et tout segment TS qui n'en contient pas ne se décode pas seul — servir en MP4 fragmenté (l'init porte SPS/PPS) ou réinsérer les paramètres à chaque image clé (\`-bsf:v dump_extra=freq=keyframe\`).`,
    );
  if (counts.beforeParams > 0)
    warnings.push(
      `${counts.beforeParams} image(s) avant le premier SPS/PPS de l'échantillon : rien ne s'affiche jusque-là, et ffmpeg s'en plaint autant de fois (« non-existing PPS », « no frame! »). Normal en tête d'une capture ouverte en cours de route ; dans un segment servi, c'est une panne — il ne se décode pas seul (répéter SPS/PPS à chaque image clé : \`-bsf:v dump_extra=freq=keyframe\`, ou MP4 fragmenté).`,
    );
  if (counts.unreadable > 0)
    warnings.push(
      `${counts.unreadable} image(s) dont l'en-tête ne se lit pas (PPS inconnu alors que des paramètres existent, ou tranche tronquée) : passer le fichier à scripts/decode-check.mjs — si ffmpeg s'en plaint aussi, le navigateur ne décodera pas ces images.`,
    );
} else if (video) {
  videoReport = {
    skipped: `codec ${video.codec_name} : seul H.264 est analysé ici`,
  };
}

print({
  input,
  format: info.format?.format_name ?? null,
  startGap,
  streams,
  video: videoReport,
  warnings,
});
