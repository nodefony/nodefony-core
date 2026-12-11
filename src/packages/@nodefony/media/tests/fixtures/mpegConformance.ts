/**
 * Les FICHIERS DE CONFORMITÉ officiels du format de fichier MPEG (cadre
 * d'ISO/IEC 14496-32, dépôt `MPEGGroup/FileFormatConformance`, licence Clear
 * BSD) : des MP4 écrits par d'autres que ffmpeg, que `Mp4Demuxer` doit lire
 * (`clientMediaMp4Conformance.test.ts`). Jamais redistribués par la lib :
 * téléchargés à la demande depuis le commit MPEG ÉPINGLÉ (`COMMIT`), chacun
 * vérifié par le md5 de son JSON de description, recopié ici pour que la liste
 * ne bouge pas sous les tests. Rangés avec ce JSON et le `LICENSE` du dépôt.
 * Les fichiers associés (`associated_files` : segment qui suit un en-tête,
 * données d'une référence externe, clés) viennent avec, vérifiés par le
 * sha256 de leur pointeur Git LFS.
 *
 * Remplir le dossier (depuis `app/`) :
 *
 *     node frontend/src/tests/fixtures/mpegConformance.ts
 *     node frontend/src/tests/fixtures/mpegConformance.ts --out <dossier>
 *
 * Écartés : `isobmff/14_large.mp4.zip` et `isobmff/LargerThan4GB.mp4.zip`
 * (4 Gio chacun une fois décompressés ; les adresses 64 bits sont prouvées par
 * une source virtuelle de 5 Gio), `isobmff/FX-VY-9436R.3_qhd.mp4` (25 Mo, sans
 * description ; sa variante de 0,5 Mo est prise), les `.iso3` (pistes
 * d'indication FEC/FLUTE, pas des fichiers de lecture).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** Commit de `MPEGGroup/FileFormatConformance` (2025-05-29) — celui de `skill/references/mpeg/`. */
export const COMMIT = "767a5bcb9fa4841d1b3bb0ca112a6e7d4c6bf067";
const RAW = `https://raw.githubusercontent.com/MPEGGroup/FileFormatConformance/${COMMIT}/`;
const LFS = `https://media.githubusercontent.com/media/MPEGGroup/FileFormatConformance/${COMMIT}/`;
const PUBLISHED = "data/file_features/published/";

/** Le dossier de rangement par défaut, à côté de ce fichier. */
export const CONFORMANCE_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "mpeg-conformance",
);

/** `dossier/nom` sous `data/file_features/published/` → md5 de son JSON. */
export const CONFORMANCE_FILES: ReadonlyMap<string, string> = new Map([
  ["3gp/female_amr67_hinted.3gp", "d083dc839c5bfc1ef9d9691362fe89b8"],
  ["3gp/female_amr67DTX_hinted.3gp", "42470ae880a229e0974e4ff291929da2"],
  ["3gp/male_amr122.3gp", "f7f5276d42809948a6f4b88683af9ce3"],
  ["3gp/male_amr122DTX.3gp", "b63538e2d017db79cf88a781dbfec410"],
  ["3gp/pdin_example.3gp", "34ccc150a00760d442761383fa44c2a7"],
  ["3gp/rs_example_r1.3gp", "28ae575b8d6fc3628bf9faf36c6f2f66"],
  ["isobmff/01_simple.mp4", "21aaa557260d9aa40a3797cddbb8bfe1"],
  ["isobmff/02_dref_edts_img.mp4", "b3977389fcb547d6e120300c376fa17b"],
  ["isobmff/03_hinted.mp4", "905ab1fb840c65a2ef3e00d6992a6e62"],
  ["isobmff/04_bifs_video.mp4", "49cfef85b6b83ecdcad06a890d9c5494"],
  [
    "isobmff/05_bifs_video_protected_v2.mp4",
    "a119f7e8f2450deee97942a37d9e565b",
  ],
  ["isobmff/06_bifs.mp4", "cc7fe4187bcb04792bfe1ff3bb320536"],
  ["isobmff/07_bifs_sprite.mp4", "0b36fc6327195c78252ba5031e8cd9a3"],
  ["isobmff/08_bifs_carousel_v2.mp4", "5716dc9d8d56868fa3cf76efb9d46a3e"],
  ["isobmff/09_text.mp4", "5fe3dcd9b71c7abde75110f1cc39a392"],
  ["isobmff/10_fragments.mp4", "56367e4e66fa48b58edd11ab20558a4b"],
  ["isobmff/12_metas_v2.mp4", "8f27892078cd1ebb2befdf60f2b658a5"],
  ["isobmff/13_long.mp4", "8c06ddd0fe15cc4f00ba32823af987f4"],
  ["isobmff/16_vtt.mp4", "32eb8f30df0a12cbbbed1f908413aafe"],
  ["isobmff/17_negative_ctso.mp4", "5f4068bc8037c1f15641dbe8cb439274"],
  ["isobmff/18_pssh_v2.mp4", "d114625316391b9312a061679c3c0542"],
  ["isobmff/19_ttml.mp4", "c634afe5e9a4a46ebe7b676ef8f8a7f6"],
  ["isobmff/20_stxt.mp4", "c606629e45caefb43ca74c2e46614984"],
  ["isobmff/21_segment.mp4", "4e014e852cd5dfed00b8482a73bd8141"],
  ["isobmff/22_tx3g.mp4", "6a64cc4c31ea615f6b79d6fb671487da"],
  ["isobmff/a1-foreman-QCIF.mp4", "b9da5db62ee3751e2d3163e0a9ff7ff4"],
  ["isobmff/a10-foreman_QCIF-raw.mp4", "3762518688b90bc2234bb81fcd6d0a4f"],
  ["isobmff/a2-foreman-QCIF-hinted.mp4", "49f51f7e20e69f02796248ed5900c27b"],
  ["isobmff/a3-tone-protected.mp4", "0ca4e979d1baabb89559d72be35ae372"],
  ["isobmff/a3b-tone-deprot.mp4", "e58e9e4da634ff531b49825795a9e541"],
  ["isobmff/a4-tone-fragmented.mp4", "bc0c9b2fbb3962c09e52af779024abf0"],
  ["isobmff/a5-foreman-AVC.mp4", "da114d23f0e95b7f002836a29f0cfc8b"],
  ["isobmff/a6_tone_multifile.mp4", "1e7efbe1f9ff0d4df489e69b24457ad4"],
  ["isobmff/a7-tone-oddities.mp4", "d7f2af6d77225f61b146c7b910fe7ecb"],
  ["isobmff/a8-foreman_QCIF_edit.mp4", "c889092cb2e2ea807e6b96beb385a32d"],
  ["isobmff/a9-aac-samplegroups-edit.mp4", "37a4ed77ee71f0535fdddac1a9a88d0e"],
  ["isobmff/f1.mp4", "6138df9c5b0dd2c2c3cae3b7408beb5d"],
  ["isobmff/f2.mp4", "484468147e422150b2fd094bdd0ff063"],
  ["isobmff/fragment_random_access-2.mp4", "0395050b96deda8e568e5b7a11a9ec6a"],
  [
    "isobmff/fragment-random-access-1+AF8-rev1.mp4",
    "515ab2abcff5db65691e6c04974bbc2f",
  ],
  ["isobmff/FX-VY-9436R.3_qhd-variant.mp4", "85e21115fa907829057c24cfc63af372"],
  ["isobmff/restricted.mp4", "f38f51702c2ffca5e2ce273f9f3230cb"],
  [
    "isobmff/rtp_rtcp_reception_hint_tracks_v2.mp4",
    "da94ab16200d99c24c4bdb3ab4811795",
  ],
  ["isobmff/sg-tl-st.mp4", "db65750b2a7845307ce433f8b68d742e"],
  ["isobmff/timed-metadata.mp4", "ba20172d771195319fef70f93c67af1a"],
  ["nalu/hevc/aggr_hvc1.mp4", "1c9862a202fee5333ec5760a4b0ae3cf"],
  ["nalu/hevc/alst_hvc1.mp4", "0f59fd049b9652640a8a49beb1a882ce"],
  ["nalu/hevc/hev1_clg1_header.mp4", "b74a257be7d85913e53bdbe04c25e1e0"],
  ["nalu/hevc/hev1_only.mp4", "7410c47193d685552cc77518cb454b94"],
  [
    "nalu/hevc/hevc_hev1_hev2_extractors.mp4",
    "2338997fea86056666a2102e7f57d013",
  ],
  ["nalu/hevc/hevc_hev1_hev2_implicit.mp4", "8065fa4a12b2492f56e9f72f65ab4c60"],
  [
    "nalu/hevc/hevc_hvc1_hvc2_extractors.mp4",
    "1d12f7a63f442b904af5e5d8f771b8aa",
  ],
  ["nalu/hevc/hevc_hvc1_hvc2_implicit.mp4", "1b8a66e534f018146f1077e59b80a154"],
  [
    "nalu/hevc/hevc_tiles_multiple_tracks_empty_base.mp4",
    "a2c1be2a55c4024b20f6a33f2ae18b45",
  ],
  [
    "nalu/hevc/hevc_tiles_multiple_tracks.mp4",
    "0c0ff74d96fcb48db7b3b84edf01a4ab",
  ],
  [
    "nalu/hevc/hevc_tiles_single_track_nalm_all_intra.mp4",
    "d68e7496bac8332bad53490d991bf6f9",
  ],
  [
    "nalu/hevc/hevc_tiles_single_track_nalm_rle.mp4",
    "8fe0d0c9b46bcb162988f32375ef1998",
  ],
  [
    "nalu/hevc/hevc_tiles_single_track_nalm.mp4",
    "2c6bc3289b138c0996540a8cc333d6a2",
  ],
  [
    "nalu/hevc/hevc_tiles_single_track_trif_full_picture.mp4",
    "8a14edab3470c4985a23068d25c4657d",
  ],
  ["nalu/hevc/hvc1_only.mp4", "5f87f46cb612367e5596a99bb4f90490"],
  ["nalu/hevc/hvc2_extractors.mp4", "f157db18c7212cd640680c43e2957d51"],
  ["nalu/hevc/subs_slice_hvc1.mp4", "4ccf89617f15dbae859e5a3d7607c45c"],
  ["nalu/hevc/subs_tile_hvc1.mp4", "2b2fbebfcfd77fe0484f39284900ff70"],
  ["nalu/hevc/trgr_hvc1.mp4", "d64e96559d27d3c51457b58281bb0a99"],
]);

/** Les fichiers associés → sha256 de leur pointeur Git LFS. */
const ASSOCIATED: ReadonlyMap<string, string> = new Map([
  [
    "isobmff/a3c-prot-keys.txt",
    "611edfddb716ff66bc3b6ba2d8e9e14f719b38d82bfe4198db0a81efa503cc3b",
  ],
  [
    "isobmff/myData.dat",
    "bbaca15c4e3b5c5f6130afbab87623e42332edb857e355a365595d0c149a2fdd",
  ],
  [
    "nalu/hevc/hev1_clg1_segment.m4s",
    "39cfbd092f0f48bb87cd2406c238bbbfe0df52bcfb5d06bf5905725ae08c5217",
  ],
]);

/** Le JSON de description d'un fichier : même nom, extension `.json`. */
export const describedBy = (file: string): string =>
  file.replace(/\.[^./]+$/u, ".json");

const url = (base: string, path: string): string =>
  base + path.split("/").map(encodeURIComponent).join("/");

async function fetchBytes(address: string): Promise<Uint8Array> {
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${response.status} ${address}`);
  return new Uint8Array(await response.arrayBuffer());
}

const hash = (kind: "md5" | "sha256", bytes: Uint8Array): string =>
  createHash(kind).update(bytes).digest("hex");

/**
 * Télécharge ce qui manque dans `out` (ou n'a pas le bon md5) ; rend les
 * lignes du compte rendu et le nombre d'échecs.
 */
export async function fetchConformance(
  out: string = CONFORMANCE_DIR,
  only: readonly string[] = [],
): Promise<{ lines: string[]; failed: number }> {
  const lines: string[] = [];
  let failed = 0;
  mkdirSync(out, { recursive: true });
  if (!existsSync(join(out, "LICENSE")))
    writeFileSync(join(out, "LICENSE"), await fetchBytes(url(RAW, "LICENSE")));
  const wanted = only.length > 0 ? only : [...CONFORMANCE_FILES.keys()];
  const files = [...wanted, ...ASSOCIATED.keys()];
  for (const file of files) {
    const target = join(out, file);
    const md5 = CONFORMANCE_FILES.get(file);
    const sha256 = ASSOCIATED.get(file);
    try {
      if (md5 === undefined && sha256 === undefined)
        throw new Error("absent de la liste");
      const ok = (bytes: Uint8Array): boolean =>
        md5 === undefined
          ? hash("sha256", bytes) === sha256
          : hash("md5", bytes) === md5;
      if (existsSync(target) && ok(readFileSync(target))) {
        lines.push(`déjà là  ${file}`);
        continue;
      }
      const bytes = await fetchBytes(url(LFS, PUBLISHED + file));
      if (!ok(bytes)) throw new Error("empreinte fausse");
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
      if (md5 !== undefined)
        writeFileSync(
          join(out, describedBy(file)),
          await fetchBytes(url(RAW, PUBLISHED + describedBy(file))),
        );
      lines.push(`ok       ${file} (${bytes.length} o)`);
    } catch (error) {
      failed++;
      lines.push(`échec    ${file} : ${String(error)}`);
    }
  }
  return { lines, failed };
}

const main = process.argv.at(1);
if (main !== undefined && resolve(main) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const out = at === -1 ? CONFORMANCE_DIR : resolve(args[at + 1] ?? ".");
  const { lines, failed } = await fetchConformance(out);
  process.stdout.write(`${lines.join("\n")}\n`);
  process.exitCode = failed === 0 ? 0 : 1;
}
