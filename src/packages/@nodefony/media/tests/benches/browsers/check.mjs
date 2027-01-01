// Ce que le lanceur relit des fichiers déposés par les pages.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Les couples instant, valeur qu'un filtre `metadata=print` écrit. */
function printed(file, args, key) {
  const run = spawnSync(
    "ffmpeg",
    ["-v", "error", "-copyts", "-i", file, ...args, "-f", "null", "-"],
    {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const out = [];
  let t = Number.NaN;
  for (const line of run.stdout.split("\n")) {
    const time = /pts_time:(-?[\d.]+)/u.exec(line);
    if (time !== null) t = Number(time[1]);
    if (line.startsWith(`${key}=`)) {
      const v = Number(line.slice(key.length + 1));
      out.push([t, Number.isFinite(v) ? v : -200]);
    }
  }
  return out;
}

/** Les débuts des bips (s) : par tranches d'1 ms, après 100 ms de silence. */
function beepsOf(file) {
  const RMS = "lavfi.astats.Overall.RMS_level";
  const filter = `aresample=48000,asetnsamples=n=48:p=0,astats=metadata=1:reset=1,ametadata=print:key=${RMS}:file=-`;
  const beeps = [];
  let quiet = 0;
  for (const [t, level] of printed(
    file,
    ["-map", "0:a:0", "-af", filter],
    RMS,
  )) {
    if (level > -30 && quiet >= 100) beeps.push(t);
    quiet = level > -30 ? 0 : quiet + 1;
  }
  return beeps;
}

/** Chaque image d'un fichier : son instant (s), et le numéro lu dans ses 20 pavés. */
function numbersOf(file) {
  const Y = "lavfi.signalstats.YAVG";
  const times = printed(
    file,
    [
      "-map",
      "0:v:0",
      "-vf",
      `signalstats,metadata=print:key=${Y}:file=-`,
      "-fps_mode",
      "passthrough",
    ],
    Y,
  ).map(([t]) => t);
  const pads = execFileSync(
    "ffmpeg",
    [
      "-v",
      "fatal",
      "-i",
      file,
      "-map",
      "0:v:0",
      "-vf",
      "scale=5:4:flags=area,format=gray",
      "-fps_mode",
      "passthrough",
      "-f",
      "rawvideo",
      "-",
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  if (pads.length !== times.length * 20)
    throw new Error(`${times.length} instants, ${pads.length / 20} images`);
  return times.map((t, i) => {
    const bit = (k) => pads[i * 20 + k] > 128;
    let n = 0;
    for (let k = 0; k < 10; k++) {
      if (bit(k) === bit(k + 10)) return { t, n: -1 };
      if (bit(k)) n += 2 ** k;
    }
    return { t, n };
  });
}

/** Le direct pris : images NEUVES page cachée, et écart de chaque bip à l'image. */
export function checkLive(dir) {
  const file = join(dir, "live.mp4");
  const { image, from, to } = JSON.parse(
    readFileSync(join(dir, "live.json"), "utf8"),
  );
  const frames = numbersOf(file);
  const fresh = (a, b) => {
    const before = new Set(frames.filter((f) => f.t < a).map((f) => f.n));
    const seen = new Set(
      frames
        .filter((f) => f.t >= a && f.t < b && f.n >= 0 && !before.has(f.n))
        .map((f) => f.n),
    );
    return Math.round((seen.size / (b - a)) * 10) / 10;
  };
  // L'image n est née à n/25 s du direct, un bip à chaque seconde entière.
  const gaps = beepsOf(file).flatMap((b) => {
    const near = frames.findLast((f) => f.t <= b && f.n >= 0);
    if (near === undefined || b - near.t > 0.1) return [];
    const lag = near.t - near.n / 25;
    return [{ t: b, ms: Math.round((b - lag - Math.round(b - lag)) * 1000) }];
  });
  const inside = (g) => g.t >= from && g.t < to;
  const hidden = gaps.filter(inside).map((g) => g.ms);
  const visible = gaps.filter((g) => !inside(g)).map((g) => g.ms);
  const rate = fresh(from, to);
  // L'image de l'élément est le point de comparaison : mesurée, jamais jugée.
  const judged = image === "decode";
  const label = judged ? "" : " (mesuré, non jugé)";
  return [
    {
      name: `images neuves par seconde, page visible${label}`,
      ok: !judged || fresh(0, from) >= 20,
      got: fresh(0, from),
    },
    {
      name: `images neuves par seconde, page cachée (au moins 20)${label}`,
      ok: !judged || rate >= 20,
      got: { rate, hiddenS: Math.round((to - from) * 10) / 10 },
    },
    {
      name: `le son sur l'image, à une image près (ms)${label}`,
      ok:
        !judged ||
        (hidden.length >= 7 &&
          [...hidden, ...visible].every((g) => Math.abs(g) <= 40)),
      got: { visible, hidden },
    },
  ];
}

/** La prise : pistes, décodage sans erreur, et chaque flash sur son bip. */
export function checkTake(dir) {
  const file = join(dir, "take.mp4");
  const { streams } = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-count_frames",
      "-show_streams",
      "-of",
      "json",
      file,
    ]).toString(),
  );
  const kinds = streams.map(
    (s) => `${s.codec_name} ${Number(s.duration).toFixed(2)} s`,
  );
  const image = streams.find((s) => s.codec_type === "video");
  const sound = streams.find((s) => s.codec_type === "audio");
  const errors = spawnSync(
    "ffmpeg",
    // La base de temps du fichier : ramenées à sa cadence moyenne, deux images
    // un peu rapprochées auraient la même date, sans défaut du fichier.
    ["-v", "error", "-i", file, "-enc_time_base:v", "demux", "-f", "null", "-"],
    { encoding: "utf8" },
  ).stderr;

  const YAVG = "lavfi.signalstats.YAVG";
  const frames = printed(
    file,
    ["-map", "0:v:0", "-vf", `signalstats,metadata=print:key=${YAVG}:file=-`],
    YAVG,
  );
  const flashes = frames
    .filter(([, y], i) => y > 128 && i > 0 && frames[i - 1][1] <= 128)
    .map(([t]) => t);
  const beeps = beepsOf(file);
  const gaps = flashes.flatMap((t) => {
    const near = beeps
      .map((x) => x - t)
      .toSorted((x, y) => Math.abs(x) - Math.abs(y))[0];
    return near !== undefined && Math.abs(near) < 0.5
      ? [Math.round(near * 1000)]
      : [];
  });
  return [
    {
      name: "ffprobe : image et son de même durée",
      ok:
        image?.codec_name === "h264" &&
        ["aac", "opus"].includes(sound?.codec_name) &&
        Math.abs(Number(image.duration) - Number(sound.duration)) < 0.2,
      got: kinds,
    },
    {
      name: "ffmpeg décode sans erreur",
      ok: errors === "",
      got: errors.slice(0, 300),
    },
    {
      name: "chaque flash à moins d'une image de son bip (ms)",
      ok: gaps.length >= 4 && gaps.every((g) => Math.abs(g) < 40),
      got: gaps,
    },
  ];
}

/** Les échantillons de la dynamique, contre ceux du dernier passage de Chrome. */
export function checkSamples(dir, witness) {
  return ["compressor", "limiter"].map((name) => {
    const read = (from) => {
      const b = readFileSync(join(from, `${name}.f32`));
      return new Float32Array(
        b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
      );
    };
    const label = `${name} : les échantillons de Chrome (écart, dB)`;
    if (!existsSync(join(witness, `${name}.f32`)))
      return {
        name: label,
        ok: false,
        got: "lancer d'abord --chrome sound/dynamics",
      };
    const got = read(dir);
    const want = read(witness);
    let gap = got.length === want.length ? 0 : 1;
    // Après 0,6 s : sans `cancelAndHoldAtTime` (Firefox), la lib fait partir
    // ses rampes 20 ms plus tard (`LATE_ORDER_S`), l'entrée en service compris.
    for (let i = 28_800; i < want.length; i++)
      gap = Math.max(gap, Math.abs(got[i] - want[i]));
    const level = gap === 0 ? "aucun" : Math.round(20 * Math.log10(gap));
    return { name: label, ok: gap < 10 ** (-90 / 20), got: level };
  });
}
