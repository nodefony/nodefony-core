/**
 * Les fixtures MP4 : des fichiers courts, produits par ffmpeg sur des signaux
 * de synthèse (mire, sinus, impulsions). Chaque entrée porte SA commande ;
 * `NF_MP4_FIXTURES=1 npx vitest run clientMediaMp4.test` les refabrique toutes
 * (ffmpeg 9.0.1 pour celles du dépôt).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MP4_DIR = dirname(fileURLToPath(import.meta.url));

const VIDEO = "-f lavfi -i testsrc2=s=160x120:r=25:d=1";
const TONE = "-f lavfi -i sine=f=440:r=48000:d=1";
/** Pour le PCM, qui pèse : un dixième de seconde. */
const SHORT = "-f lavfi -i sine=f=440:r=48000:d=0.1";
const X264 = "-c:v libx264 -preset veryfast -bf 2 -g 12 -pix_fmt yuv420p";
/** Les phrases des fixtures de sous-titres : `phrases.vtt`, dans ce dossier (`$DIR`). */
const PHRASES = "-i $DIR/phrases.vtt";
/** Une impulsion par canal : le canal `c` claque à la trame `100 × (c + 1)`. */
const impulses = (channels: number, layout: string): string =>
  `-f lavfi -i aevalsrc=${Array.from(
    { length: channels },
    (_, c) => `eq(n\\,${100 * (c + 1)})`,
  ).join("|")}:s=48000:d=0.05:c=${layout}`;

/** Nom du fichier → arguments de ffmpeg (la sortie s'y ajoute). */
export const MP4_FIXTURES: Readonly<Record<string, string | undefined>> = {
  "avc-aac-progressive.mp4": `${VIDEO} ${TONE} ${X264} -c:a aac -b:a 48k -metadata title=mire -metadata artist=synthese`,
  "avc-aac-faststart.mp4": `${VIDEO} ${TONE} ${X264} -c:a aac -b:a 48k -movflags +faststart`,
  "avc-aac-fragmented.mp4": `${VIDEO} ${TONE} ${X264} -c:a aac -b:a 48k -movflags +frag_keyframe+empty_moov+default_base_moof`,
  "avc-aac-sidx.mp4": `${VIDEO} ${TONE} ${X264} -c:a aac -b:a 48k -movflags +frag_keyframe+empty_moov+default_base_moof+global_sidx+skip_trailer`,
  "avc-aac-noindex.mp4": `${VIDEO} ${TONE} ${X264} -c:a aac -b:a 48k -movflags +frag_keyframe+empty_moov+default_base_moof+skip_trailer`,
  "avc3-fragmented.mp4": `${VIDEO} ${X264} -tag:v avc3 -movflags +frag_keyframe+empty_moov`,
  // La fin de la présentation (`IVideoTrack.endS`) : images B sans liste de
  // montage, à 29,97 i/s, et une image qui commence après le son (un montage
  // vide en tête, puis le segment).
  "avc-noelst.mp4": `${VIDEO} ${X264} -use_editlist 0`,
  "avc-2997.mp4": `-f lavfi -i testsrc2=s=160x120:r=30000/1001:d=1 ${X264}`,
  "avc-aac-late.mp4": `-itsoffset 0.2 ${VIDEO} ${TONE} ${X264} -c:a aac -b:a 48k`,
  "hevc-hvc1.mp4": `${VIDEO} -c:v libx265 -preset ultrafast -x265-params log-level=error -tag:v hvc1 -pix_fmt yuv420p`,
  "hevc-hev1.mp4": `${VIDEO} -c:v libx265 -preset ultrafast -x265-params log-level=error -tag:v hev1 -pix_fmt yuv420p`,
  "av1.mp4": `${VIDEO} -c:v libsvtav1 -preset 12 -svtav1-params lp=1 -g 12 -pix_fmt yuv420p`,
  "vp9.mp4": `${VIDEO} -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -g 12 -pix_fmt yuv420p`,
  "mpeg4-part2.mp4": `${VIDEO} -c:v mpeg4 -g 6 -q:v 20 -frames:v 12`,
  "mpeg2.mp4": `${VIDEO} -c:v mpeg2video -g 6 -q:v 20 -frames:v 12`,
  "avc-rotated-anamorphic.mp4": `-noautorotate -display_rotation 90 ${VIDEO} ${X264} -vf setsar=4/3,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv`,
  "mpeg4-interlaced.mov": `${VIDEO} -c:v mpeg4 -flags +ildct+ilme -field_order tt -g 6 -q:v 20 -frames:v 12`,
  "opus.mp4": `${TONE} -c:a libopus -b:a 32k`,
  "opus-51.mp4": `${impulses(6, "5.1")} -c:a libopus -b:a 96k`,
  "flac.mp4": `${TONE} -ac 2 -c:a flac`,
  "flac-51.mp4": `${impulses(6, "5.1")} -c:a flac -sample_fmt s16`,
  "flac-71.mp4": `${impulses(8, "7.1")} -c:a flac -sample_fmt s16`,
  "pcm-s16.mp4": `${SHORT} -ac 2 -c:a pcm_s16le`,
  "pcm-s24-51.mp4": `${impulses(6, "5.1")} -c:a pcm_s24le`,
  "pcm-s24-51side.mp4": `${impulses(6, "5.1(side)")} -c:a pcm_s24le`,
  "pcm-s24-71.mp4": `${impulses(8, "7.1")} -c:a pcm_s24le`,
  "pcm-s24-fragmented.mp4": `-f lavfi -i sine=f=440:r=48000:d=0.3 -c:a pcm_s24le -movflags +frag_keyframe+empty_moov+default_base_moof -frag_duration 100000`,
  "pcm-f32.mp4": `${SHORT} -c:a pcm_f32le`,
  "pcm-s16be.mp4": `${SHORT} -c:a pcm_s16be`,
  "pcm-96k.mp4": `-f lavfi -i sine=f=440:r=96000:d=0.05 -c:a pcm_s24le`,
  "pcm-sowt.mov": `${SHORT} -c:a pcm_s16le`,
  "pcm-twos.mov": `${SHORT} -c:a pcm_s16be`,
  "pcm-lpcm.mov": `${impulses(6, "5.1")} -c:a pcm_s24le`,
  "ac3.mp4": `${TONE} -ac 6 -c:a ac3 -b:a 192k`,
  "eac3.mp4": `${TONE} -ac 6 -c:a eac3 -b:a 192k`,
  "mp3.mp4": `${TONE} -c:a libmp3lame -b:a 48k`,
  // Sous-titres `mov_text` (tx3g) depuis `phrases.vtt` (à côté) : une
  // phrase sur deux lignes en UTF-8, deux phrases bout à bout, un trou.
  "avc-aac-movtext.mp4": `${VIDEO} ${TONE} ${PHRASES} ${X264} -c:a aac -b:a 48k -c:s mov_text -metadata:s:s:0 language=fra`,
  "movtext-fragmented.mp4": `${VIDEO} ${PHRASES} ${X264} -c:s mov_text -metadata:s:s:0 language=fra -movflags +frag_keyframe+empty_moov+default_base_moof`,
};

/** Refabrique une fixture par sa commande (déterministe : `-bitexact`, un fil). */
export function makeMp4Fixture(name: string): void {
  const args = MP4_FIXTURES[name];
  if (args === undefined) throw new Error(`fixture inconnue : ${name}`);
  execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...args.split(" ").map((arg) => arg.replace("$DIR", MP4_DIR)),
      "-threads",
      "1",
      "-fflags",
      "+bitexact",
      "-flags:v",
      "+bitexact",
      "-flags:a",
      "+bitexact",
      "-strict",
      "experimental",
      join(MP4_DIR, name),
    ],
    { stdio: "pipe" },
  );
}

/** Les octets d'une fixture. */
export function mp4Fixture(name: string): Uint8Array {
  const file = join(MP4_DIR, name);
  if (!existsSync(file)) throw new Error(`fixture absente : ${name}`);
  return new Uint8Array(readFileSync(file));
}
