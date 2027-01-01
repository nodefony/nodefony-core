// Les médias des essais : fabriqués par ffmpeg, une fois, jamais versionnés.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const b = "(floor(X/128)+5*floor(Y/90))";
const bit = `if(lt(${b},10),mod(floor(N/pow(2,${b})),2),1-mod(floor(N/pow(2,${b}-10)),2))`;
/** Le numéro d'image en 20 pavés : 10 bits, puis leur complément. */
const numbered = (s) => [
  "-f",
  "lavfi",
  "-i",
  `nullsrc=s=640x360:r=25:d=${s},geq=lum='16+219*${bit}':cb=128:cr=128`,
];
const input = (graph) => ["-f", "lavfi", "-i", graph];
const H264 = [
  "-c:v",
  "libx264",
  "-pix_fmt",
  "yuv420p",
  "-profile:v",
  "high",
  "-level",
  "3.1",
];
const FIELDS = ["-flags", "+ildct+ilme", "-x264-params", "tff=1"];
const AAC = ["-c:a", "aac", "-b:a", "128k"];

const FILES = {
  // 6 s, images B, son de même durée.
  "numbered.mp4": [
    ...numbered(6),
    ...input("sine=f=440:r=48000:d=6"),
    ...H264,
    "-bf",
    "2",
    "-g",
    "25",
    "-crf",
    "12",
    ...AAC,
  ],
  // La même, en fragments d'une demi-seconde.
  "fragments.mp4": [
    ...numbered(6),
    ...input("sine=f=440:r=48000:d=6"),
    ...H264,
    "-bf",
    "0",
    "-g",
    "12",
    "-keyint_min",
    "12",
    "-sc_threshold",
    "0",
    "-crf",
    "12",
    ...AAC,
    "-movflags",
    "frag_keyframe+empty_moov+default_base_moof",
  ],
  // Codées en trames : 640 × 360, puis 720 × 576.
  "fields.mp4": [
    ...numbered(12),
    ...H264,
    ...FIELDS,
    "-g",
    "25",
    "-crf",
    "14",
    "-movflags",
    "+faststart",
  ],
  "wide.mp4": [
    ...input("testsrc2=size=720x576:rate=25:duration=12"),
    ...H264,
    ...FIELDS,
    "-g",
    "25",
    "-movflags",
    "+faststart",
  ],
  // Chaque seconde, une image blanche et un bip qui commencent ensemble.
  "flash.mp4": [
    ...input("color=c=black:s=640x360:r=25:d=8"),
    ...input(
      "aevalsrc='if(lt(mod(t\\,1)\\,0.04)\\,0.5*sin(2*PI*1000*t)\\,0)':s=48000:d=8",
    ),
    "-vf",
    "drawbox=c=white:t=fill:enable='lt(mod(t\\,1)\\,0.04)'",
    ...H264,
    "-g",
    "25",
    ...AAC,
    "-movflags",
    "+faststart",
  ],
};

/** Ce que dure le direct, et un de ses segments (s). */
export const LIVE = { seconds: 40, segment: 2 };

const ffmpeg = (args, cwd) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], {
    cwd,
    stdio: ["ignore", "ignore", "inherit"],
  });

/** Une « chaîne » HLS à deux langues. */
function channel(dir, name, size) {
  ffmpeg(
    [
      ...input(`testsrc2=size=${size}:rate=25`),
      ...input("sine=f=440:r=48000"),
      ...input("sine=f=880:r=48000"),
      "-t",
      "30",
      "-map",
      "0:v",
      "-map",
      "1:a",
      "-map",
      "2:a",
      ...H264,
      "-preset",
      "ultrafast",
      "-g",
      "50",
      "-keyint_min",
      "50",
      "-sc_threshold",
      "0",
      "-c:a",
      "aac",
      "-b:a",
      "64k",
      "-f",
      "hls",
      "-hls_time",
      "2",
      "-hls_playlist_type",
      "vod",
      "-hls_segment_filename",
      `${name}/%v/%d.ts`,
      "-var_stream_map",
      "v:0,agroup:aud,name:video a:0,agroup:aud,language:fr,name:fr,default:yes a:1,agroup:aud,language:en,name:en",
      "-master_pl_name",
      "master.m3u8",
      `${name}/%v/index.m3u8`,
    ],
    dir,
  );
  // Selon sa version, ffmpeg range la liste principale avec la première variante.
  const inside = join(dir, name, "video", "master.m3u8");
  if (existsSync(inside))
    writeFileSync(join(dir, name, "master.m3u8"), readFileSync(inside));
}

/** Les segments du direct : images numérotées, un bip au début de chaque seconde. */
function live(dir) {
  mkdirSync(join(dir, "live"), { recursive: true });
  ffmpeg(
    [
      ...numbered(LIVE.seconds),
      ...input(
        `aevalsrc='if(lt(mod(t\\,1)\\,0.04)\\,0.5*sin(2*PI*1000*t)\\,0)':s=48000:d=${LIVE.seconds}`,
      ),
      ...H264,
      "-preset",
      "veryfast",
      "-g",
      "50",
      "-keyint_min",
      "50",
      "-sc_threshold",
      "0",
      "-crf",
      "14",
      ...AAC,
      "-f",
      "hls",
      "-hls_time",
      String(LIVE.segment),
      "-hls_playlist_type",
      "vod",
      "-hls_segment_filename",
      "live/%d.ts",
      "live/vod.m3u8",
    ],
    dir,
  );
}

/** Fabrique dans `dir` ce qui manque. */
export function makeMedia(dir) {
  mkdirSync(dir, { recursive: true });
  for (const [file, args] of Object.entries(FILES))
    if (!existsSync(join(dir, file))) ffmpeg([...args, file], dir);
  for (const [name, size] of [
    ["one", "640x360"],
    ["two", "480x270"],
  ])
    if (!existsSync(join(dir, name, "master.m3u8"))) channel(dir, name, size);
  if (!existsSync(join(dir, "live", "vod.m3u8"))) live(dir);
}
