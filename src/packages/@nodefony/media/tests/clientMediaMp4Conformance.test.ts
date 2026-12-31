/**
 * `media/format/mp4` — LECTURE des fichiers de conformité officiels du format
 * de fichier MPEG (ISO/IEC 14496-32, dépôt `MPEGGroup/FileFormatConformance`,
 * commit épinglé) : des MP4 écrits par d'autres outils que ffmpeg (GPAC,
 * logiciel de référence, 3GPP), avec ce que ffmpeg n'écrit jamais —
 * références de données externes, `trun` multiples rangés par niveau
 * temporel, fichiers mi-progressifs mi-fragmentés, décalages de composition
 * négatifs, `cslg`, `stss` vide.
 *
 * Verdict, fichier par fichier : soit LU ENTIÈREMENT — mêmes pistes que
 * `ffprobe` hors celles que le contrat ignore (chacune avec sa raison), et
 * mêmes paquets (`-show_packets -show_data_hash sha256`) —, soit REFUSÉ par un
 * défaut codé, justifié. Jamais une autre exception, jamais un résultat faux.
 *
 * Les fichiers ne sont pas dans le dépôt de la lib : sans le dossier
 * `fixtures/mpeg-conformance/`, ce fichier est sauté. Le remplir (depuis
 * `app/`) : `node frontend/src/tests/fixtures/mpegConformance.ts`.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FormatError, bytesSource } from "../src/format/core/index";
import type {
  FormatReason,
  ISample,
  ITextCue,
} from "../src/format/core/index";
import { Mp4Demuxer, readTextSample } from "../src/format/mp4/demux";
import {
  FFMPEG,
  ffmpegCues,
  ffprobePackets,
  ffprobeStreams,
} from "./fixtures/ffprobe";
import type { IProbePacket } from "./fixtures/ffprobe";
import { drain, sha256 } from "./fixtures/formatFuzz";
import { auditIso } from "./fixtures/isoSyntax";
import { CONFORMANCE_DIR, CONFORMANCE_FILES } from "./fixtures/mpegConformance";
import { cueInMs } from "./fixtures/subtitles";

vi.setConfig({ testTimeout: 60_000 });

const HERE = existsSync(CONFORMANCE_DIR);
const path = (file: string): string => join(CONFORMANCE_DIR, file);
const present = [...CONFORMANCE_FILES.keys()].filter((f) =>
  existsSync(path(f)),
);

/** Les refus attendus : le défaut, et pourquoi c'est le bon. */
const REFUSED: Readonly<Record<string, readonly [FormatReason, string]>> = {
  "isobmff/02_dref_edts_img.mp4": [
    "unsupported",
    "`dref` : échantillons dans un autre fichier (`url ` sans `same-file-media`)",
  ],
  "isobmff/04_bifs_video.mp4": [
    "unsupported",
    "`dref` : échantillons dans un autre fichier",
  ],
  "isobmff/a6_tone_multifile.mp4": [
    "unsupported",
    "`dref` : échantillons dans `myData.dat`",
  ],
  "isobmff/05_bifs_video_protected_v2.mp4": [
    "unsupported",
    "piste protégée (`sinf`)",
  ],
  "isobmff/18_pssh_v2.mp4": ["unsupported", "piste chiffrée (`encv`, `pssh`)"],
  "isobmff/a3-tone-protected.mp4": ["unsupported", "piste protégée (`enca`)"],
  "isobmff/f2.mp4": ["unsupported", "pistes protégées (`sinf`)"],
};

/**
 * Les pistes que `ffprobe` rend et que le contrat ignore, par type d'entrée
 * d'échantillon : la lib ne les rend pas, sans refuser le fichier.
 */
const IGNORED: Readonly<Record<string, string>> = {
  mp4s: "flux système MPEG-4 (OD, BIFS) : hors contrat",
  "rtp ": "piste d'indication RTP : hors contrat",
  rrtp: "piste d'indication de réception RTP : hors contrat",
  rtcp: "piste d'indication RTCP : hors contrat",
  stpp: "sous-titres TTML (`subt`) : hors contrat (D15)",
  stxt: "texte simple (`stxt`) : hors contrat (D15)",
  metx: "métadonnées XML (`metx`) : seule `mett` est au contrat",
};

/** Ce que ffprobe ne lit pas : les pistes et le nombre d'échantillons attendus, et pourquoi. */
const UNPROBED: Readonly<
  Record<string, readonly [Record<number, number>, string]>
> = {
  "isobmff/12_metas_v2.mp4": [
    { 1: 1 },
    "ffprobe refuse le fichier (`meta` de fichier) ; une image JPEG (`mp4v`, type d'objet 0x6C)",
  ],
  "isobmff/16_vtt.mp4": [
    { 1: 5 },
    "WebVTT (`wvtt`) : ffprobe refuse le fichier ; ses phrases sont vérifiées plus bas",
  ],
  "isobmff/a10-foreman_QCIF-raw.mp4": [
    { 1: 300 },
    "codec inconnu (`j420`) : décrit par son type, 300 images brutes",
  ],
  "isobmff/FX-VY-9436R.3_qhd-variant.mp4": [
    {},
    "piste `meta` d'entrée `cvar` : seule `mett` est au contrat",
  ],
};

/**
 * Écarts à ffprobe où la LIB suit la norme et ffmpeg une convention :
 * - décalages de composition négatifs : ffmpeg décale ses dts (ou ses pts)
 *   de `leastDecodeToDisplayDelta` (`cslg`), sinon du plus petit décalage ;
 *   la lib rend DT(1) = 0 et CT = DT + décalage, ce que disent `stts`,
 *   `ctts`, `tfdt` et `trun` (`cslg` n'est qu'une information) ;
 * - `stss` présent et vide : aucun échantillon de synchronisation ; ffmpeg
 *   l'ignore et les marque toutes ;
 * - groupe d'échantillons `rap ` (accès aléatoire, sample_groups.json) :
 *   ffmpeg en fait des images clés ; la lib ne dit clé qu'un échantillon de
 *   synchronisation (`stss`, `sample_is_non_sync_sample` de `trun`), seul sûr
 *   pour un `VideoDecoder` ;
 * - `sample_depends_on` = 2 avec `sample_is_non_sync_sample` = 1 : ffmpeg dit
 *   clé, la lib suit le second champ.
 * Pistes concernées, et la raison.
 */
const KEY_DIVERGENCE: ReadonlyMap<
  string,
  readonly [readonly number[], string]
> = new Map([
  ["isobmff/rtp_rtcp_reception_hint_tracks_v2.mp4", [[1], "`stss` vide"]],
  ["isobmff/17_negative_ctso.mp4", [[1], "groupe `rap `"]],
  ["isobmff/21_segment.mp4", [[1], "groupe `rap `"]],
  ["nalu/hevc/alst_hvc1.mp4", [[1], "groupe `rap `"]],
  ["nalu/hevc/subs_slice_hvc1.mp4", [[1], "groupe `rap `"]],
  ["nalu/hevc/subs_tile_hvc1.mp4", [[1], "groupe `rap `"]],
]);

/** `leastDecodeToDisplayDelta` du premier `cslg`, sinon l'opposé du plus petit décalage de composition. */
function compositionShift(
  bytes: Uint8Array,
  samples: readonly ISample[],
): number {
  const at = Buffer.from(bytes).indexOf("cslg");
  if (at >= 0)
    return -new DataView(bytes.buffer, bytes.byteOffset).getInt32(at + 12);
  let least = 0;
  for (const s of samples) least = Math.min(least, (s.pts ?? 0) - (s.dts ?? 0));
  return -least;
}

/** Les écarts d'une piste de la lib aux paquets de ffprobe ; vide = identiques. */
function differences(
  mine: readonly ISample[],
  theirs: readonly IProbePacket[],
  shift: number,
  keys: boolean,
): string[] {
  const out: string[] = [];
  if (mine.length !== theirs.length)
    out.push(`${mine.length} échantillons, ffprobe ${theirs.length}`);
  // Un seul décalage constant par piste : celui de `cslg`, sur les dts OU sur les pts.
  const first = theirs[0];
  const dShift =
    first === undefined ? 0 : (first.dts ?? 0) - (mine[0]?.dts ?? 0);
  const pShift =
    first === undefined ? 0 : (first.pts ?? 0) - (mine[0]?.pts ?? 0);
  if (
    !(dShift === 0 && pShift === 0) &&
    !(dShift === -shift && pShift === 0) &&
    !(dShift === 0 && pShift === shift)
  )
    out.push(`décalage dts ${dShift}, pts ${pShift} (attendu ${shift})`);
  let lost = 0;
  mine.forEach((s, k) => {
    const p = theirs[k];
    if (p === undefined || out.length > 4) return;
    if (
      s.dts !== (p.dts ?? 0) - dShift ||
      s.pts !== (p.pts ?? 0) - pShift ||
      s.durationTicks !== p.duration ||
      s.data.length !== p.size ||
      sha256(s.data) !== p.sha256
    )
      out.push(`#${k} : dts ${s.dts} pts ${s.pts} ≠ ${p.dts} ${p.pts}`);
    if (s.key !== p.key) {
      // Une clé de la lib l'est toujours pour ffprobe ; l'inverse est l'écart annoncé.
      if (!keys || s.key) out.push(`#${k} : clé ${s.key}, ffprobe ${p.key}`);
      else lost++;
    }
  });
  if (keys && lost === 0) out.push("écart de clés annoncé, non constaté");
  return out;
}

describe.skipIf(!HERE)(
  "mp4 — fichiers de conformité MPEG (ISO/IEC 14496-32)",
  () => {
    it("le dossier porte tous les fichiers de la liste, et la licence", () => {
      expect(present).toEqual([...CONFORMANCE_FILES.keys()]);
      expect(existsSync(path("LICENSE"))).toBe(true);
    });

    it.each(Object.entries(REFUSED))("%s : refusé (%s)", async (file, why) => {
      const [fault] = why;
      const error = await drain(
        new Mp4Demuxer(bytesSource(readFileSync(path(file)))),
      ).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(FormatError);
      expect(error instanceof FormatError && error.reason).toBe(fault);
    });

    it.each(Object.entries(UNPROBED))(
      "%s : lu sans ffprobe — %j",
      async (file, [counts]) => {
        const { info, samples } = await drain(
          new Mp4Demuxer(bytesSource(readFileSync(path(file)))),
        );
        expect(
          Object.fromEntries(
            info.tracks.map((t) => [
              t.id,
              samples.filter((s) => s.trackId === t.id).length,
            ]),
          ),
        ).toEqual(counts);
        // Image brute QCIF 4:2:0 : 176 × 144 × 1,5 octets.
        if (file.includes("raw"))
          for (const s of samples) expect(s.data.length).toBe(38016);
      },
    );

    const probed = present.filter(
      (f) => REFUSED[f] === undefined && UNPROBED[f] === undefined,
    );

    it.skipIf(!FFMPEG).each(probed)(
      "%s : lu entièrement, paquet par paquet comme ffprobe",
      async (file) => {
        const bytes = readFileSync(path(file));
        const { info, samples } = await drain(
          new Mp4Demuxer(bytesSource(bytes)),
        );
        const streams = ffprobeStreams(path(file));
        const packets = ffprobePackets(path(file));
        const ids = new Set(info.tracks.map((t) => t.id));
        // Chaque piste que ffprobe voit est rendue, ou ignorée pour une raison dite.
        streams.forEach((stream) => {
          const id = parseInt(String(stream.id), 16);
          const tag = String(stream.codec_tag_string);
          if (!ids.has(id))
            expect(
              IGNORED[tag],
              `${file} : piste ${id} (${tag})`,
            ).toBeDefined();
        });
        const shift = compositionShift(bytes, samples);
        for (const t of info.tracks) {
          const index = streams.findIndex(
            (s) => parseInt(String(s.id), 16) === t.id,
          );
          expect(index, `${file} : piste ${t.id} inconnue de ffprobe`).not.toBe(
            -1,
          );
          expect(
            differences(
              samples.filter((s) => s.trackId === t.id),
              packets.filter((p) => p.stream === index),
              shift,
              KEY_DIVERGENCE.get(file)?.[0].includes(t.id) === true,
            ),
            `${file} : piste ${t.id}`,
          ).toEqual([]);
        }
      },
    );

    it.skipIf(!FFMPEG)(
      "un segment de média après son segment d'initialisation (`hev1_clg1`) : lu comme un seul fichier",
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "mp4-conformance-"));
        const out = join(dir, "hev1_clg1.mp4");
        const joined = Buffer.concat([
          readFileSync(path("nalu/hevc/hev1_clg1_header.mp4")),
          readFileSync(path("nalu/hevc/hev1_clg1_segment.m4s")),
        ]);
        writeFileSync(out, joined);
        try {
          const { samples } = await drain(new Mp4Demuxer(bytesSource(joined)));
          const packets = ffprobePackets(out);
          expect(samples.length).toBeGreaterThan(0);
          // Échantillon 86 : `sample_depends_on` 2, mais non synchronisé.
          expect(
            differences(
              samples,
              packets,
              compositionShift(joined, samples),
              true,
            ),
          ).toEqual([]);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );

    /** Les phrases de la première piste texte d'un fichier de conformité, en ms. */
    async function cuesOf(
      file: string,
    ): Promise<{ codec: string; handler: string; cues: ITextCue[] }> {
      const { info, samples } = await drain(
        new Mp4Demuxer(bytesSource(readFileSync(path(file)))),
      );
      const track = info.tracks.find((t) => t.kind === "text");
      if (track?.kind !== "text")
        throw new Error(`${file} : aucune piste texte`);
      const handler = Buffer.from(readFileSync(path(file)));
      const at = handler.indexOf("hdlr");
      return {
        codec: track.codec,
        handler: handler.subarray(at + 12, at + 16).toString("latin1"),
        cues: samples
          .filter((s) => s.trackId === track.id)
          .flatMap((s) => readTextSample(track, s))
          .map((c) => cueInMs(c, track.timescale)),
      };
    }

    it.skipIf(!FFMPEG)(
      "`22_tx3g` (gestionnaire `text`, boîtes `styl`) : mêmes phrases et mêmes temps que `ffmpeg -f webvtt`, style sauté (TS 26.245 §5.17)",
      async () => {
        const { codec, handler, cues } = await cuesOf("isobmff/22_tx3g.mp4");
        expect([codec, handler]).toEqual(["tx3g", "text"]);
        expect(cues).toEqual(ffmpegCues(path("isobmff/22_tx3g.mp4")));
        // Les moments sans texte (échantillons de longueur 0) ne sont pas des phrases.
        expect(cues).toHaveLength(5);
        expect(cues.at(-1)?.text).toBe("and unicode: é ï ö Ä");
      },
    );

    it("`09_text` (deux descriptions `tx3g` dans un `stsd`) : les trois échantillons, dont un moment sans texte", async () => {
      // ffmpeg n'en sort pas de WebVTT (« no decoder found ») : texte relu
      // dans les octets du fichier (`mdat` : 0x320, 0x334).
      const { cues } = await cuesOf("isobmff/09_text.mp4");
      expect(cues).toEqual([
        { startTicks: 0, endTicks: 2000, text: "3GPP Text Sample" },
        { startTicks: 4000, endTicks: 6000, text: "3GPP Bold Text Sample" },
      ]);
    });

    it("`16_vtt` (`wvtt`, ISO/IEC 14496-30) : phrases (`payl`) et réglages (`sttg`) ; `vtte` et `vtta` ne sont pas des phrases", async () => {
      // Seule source : le fichier lui-même (GPAC) — ni ffmpeg ni ffprobe ne
      // l'ouvrent. Échantillons : `vtta` (0–11 s), `vttc` (11–12,5 s),
      // `vtte`, `vttc` (13–18 s), `vtta` de durée nulle.
      const { codec, cues } = await cuesOf("isobmff/16_vtt.mp4");
      expect(codec).toBe("wvtt");
      expect(cues).toEqual([
        {
          startTicks: 11000,
          endTicks: 12500,
          text: "<v Roger Bingham>We are in New York City.\nWe are looking straight down 5th Avenue.\n",
          settings: "align:start line:10",
        },
        {
          startTicks: 13000,
          endTicks: 18000,
          text: "<v Neil DeGrass Tyson>Didn't you already say that?\n",
        },
      ]);
    });

    it("`16_vtt` : le rôle de la boîte `kind` est rendu brut", async () => {
      const { info } = await drain(
        new Mp4Demuxer(bytesSource(readFileSync(path("isobmff/16_vtt.mp4")))),
      );
      const [track] = info.tracks;
      expect(track?.kind === "text" && track.role).toEqual({
        scheme: "http\\://www.w3.org/TR/html5/",
        value: "",
      });
    });

    it("saut par `mfra` (`fragment-random-access`) : sur une image clé ≤ t, sans parcourir les fragments", async () => {
      for (const file of [
        "isobmff/fragment-random-access-1+AF8-rev1.mp4",
        "isobmff/fragment_random_access-2.mp4",
      ]) {
        const demuxer = new Mp4Demuxer(bytesSource(readFileSync(path(file))));
        const info = await demuxer.open();
        expect(info.notes).not.toContain("no-index");
        const real = await demuxer.seek(5);
        expect(real).toBeLessThanOrEqual(5);
        expect(real).toBeGreaterThan(3);
        const reference =
          info.tracks.find((t) => t.kind === "video") ?? info.tracks[0];
        for await (const s of demuxer.samples()) {
          if (s.trackId !== reference?.id) continue;
          expect(s.key).toBe(true);
          expect((s.pts ?? 0) / reference.timescale).toBeCloseTo(real, 6);
          break;
        }
        await demuxer.close();
      }
    });

    it("`isoSyntax` sur les fichiers MPEG : seuls des codes hors JSON, et quatre écarts des fichiers eux-mêmes", () => {
      // Hors des JSON de MPEG, sans en être des écarts : MPEG-4 Systems
      // (14496-1/-14 : `iods`, `mp4s`, `sync`, `mpod`, `dpnd`, `odsm`,
      // `sdsm`), 3GPP (`tx3g`, `text`, `3gp*`), iTunes (`ilst`, `mdir`),
      // marques et boîtes privées.
      const outside =
        /code inconnu|gestionnaire inconnu|marque inconnue|\/rtcp\/.* : taille/u;
      const found = present
        .filter((f) => /\.(mp4|m4s)$/u.test(f))
        .flatMap((f) =>
          auditIso(new Uint8Array(readFileSync(path(f))))
            .filter((line) => !outside.test(line))
            .map((line) => `${f}${line}`),
        );
      expect([...new Set(found)]).toEqual([
        // `sdtp` : FullBox('sdtp', 0, 0) — drapeaux 1.
        "isobmff/08_bifs_carousel_v2.mp4/moov/trak/mdia/minf/stbl/sdtp : drapeaux 0x1, la syntaxe fixe 0",
        // `kind` : `utf8string value` sans zéro final.
        "isobmff/16_vtt.mp4/moov/trak/udta/kind : value : chaîne sans zéro final",
        // `stsg` : conteneur `strd` selon boxes.json, posé dans `strk`.
        "isobmff/sg-tl-st.mp4/moov/trak/udta/strk/stsg : conteneur strk non permis (strd)",
        // `vmhd` : FullBox('vmhd', 0, 1).
        "nalu/hevc/hvc2_extractors.mp4/moov/trak/mdia/minf/vmhd : drapeaux 0x0, la syntaxe fixe 1",
      ]);
    });
  },
);
