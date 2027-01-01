/**
 * `media/format/mp4` — MESURES (ADR `0034-media-contrat.md`, D15) : débit de
 * lecture et d'écriture, temps d'`open` sur le `moov` d'un fichier de 2 h,
 * coût d'un saut, mémoire, taille de la fenêtre de lecture. Pas un test :
 * rien n'y est affirmé d'une machine, les chiffres sont affichés.
 *
 *   NF_MP4_BENCH=1 npx vitest run frontend/src/tests/clientMediaMp4Bench.test.ts
 *
 * Le fichier de 2 h est fabriqué par ffmpeg (signaux de synthèse) :
 *
 *   ffmpeg -f lavfi -i testsrc2=s=64x64:r=25 -f lavfi -i sine=f=440:r=48000 \
 *     -t 7200 -c:v libx264 -preset ultrafast -g 50 -c:a aac -b:a 32k two-hours.mp4
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import { bytesSource } from "../src/format/core/index";
import type {
  IByteSink,
  INewTrack,
  ITrack,
} from "../src/format/core/index";
import { Mp4Demuxer } from "../src/format/mp4/demux";
import { Mp4Muxer } from "../src/format/mp4/mux";
import {
  fileByteSink,
  fileByteSource,
} from "../src/server/fileSource";
import { FFMPEG } from "./fixtures/ffprobe";
import { mp4Fixture } from "./fixtures/mp4/index";

const ON = process.env["NF_MP4_BENCH"] === "1";
const TMP = ON ? mkdtempSync(join(tmpdir(), "mp4-bench-")) : "";
afterAll(() => {
  if (ON) rmSync(TMP, { recursive: true, force: true });
});

const MIB = 2 ** 20;
const say = (line: string): void =>
  void process.stdout.write(`[mp4-bench] ${line}\n`);
const mib = (bytes: number): string => (bytes / MIB).toFixed(1);
const asNew = (track: ITrack): INewTrack => {
  const { id: _, durationTicks: __, ...rest } = track;
  return rest;
};

/** Mémoire résidente au plus haut, relevée à chaque appel de `sample`. */
function memory(): { sample(): void; peak(): string } {
  const start = process.memoryUsage();
  let rss = start.rss;
  let buffers = start.arrayBuffers;
  let heap = start.heapUsed;
  return {
    sample() {
      const now = process.memoryUsage();
      rss = Math.max(rss, now.rss);
      buffers = Math.max(buffers, now.arrayBuffers);
      heap = Math.max(heap, now.heapUsed);
    },
    peak: () =>
      `pic au-dessus du départ : résidente +${mib(rss - start.rss)} Mio, tas +${mib(heap - start.heapUsed)} Mio, tampons +${mib(buffers - start.arrayBuffers)} Mio`,
  };
}

/** 25 images/s de `videoBytes`, images clés toutes les 2 s, et l'audio de 1024 trames à 48 kHz. */
async function write(
  sink: IByteSink,
  seconds: number,
  videoBytes: number,
  probe: () => void,
): Promise<number> {
  const info = await new Mp4Demuxer(
    bytesSource(mp4Fixture("avc-aac-progressive.mp4")),
  ).open();
  const [video, audio] = info.tracks;
  if (video === undefined || audio === undefined) throw new Error("fixture");
  const muxer = new Mp4Muxer(sink);
  muxer.addTrack({ ...asNew(video), timescale: 25 });
  muxer.addTrack(asNew(audio));
  await muxer.start();
  const image = new Uint8Array(videoBytes).fill(0x5a);
  const sound = new Uint8Array(256).fill(0xa5);
  let written = 0;
  let a = 0;
  for (let v = 0; v < seconds * 25; v++) {
    await muxer.write({
      trackId: 1,
      dts: v,
      pts: v,
      durationTicks: 1,
      key: v % 50 === 0,
      data: image,
    });
    written += image.length;
    for (; (a * 1024) / 48000 < (v + 1) / 25; a++) {
      await muxer.write({
        trackId: 2,
        dts: a * 1024,
        pts: a * 1024,
        durationTicks: 1024,
        key: true,
        data: sound,
      });
      written += sound.length;
    }
    if (v % 250 === 0) probe();
  }
  await muxer.finish();
  return written;
}

describe.skipIf(!ON)("mp4 — mesures", () => {
  it(
    "écriture puis lecture d'un fichier fragmenté de 1 Gio",
    { timeout: 600_000 },
    async () => {
      // 10 min à 25 images/s de 70 Kio : ≈ 1 Gio.
      const SECONDS = 600;
      const IMAGE = 70_000;

      // 1. Écriture vers une cible qui jette : le coût de l'écrivain seul.
      let total = 0;
      let writes = 0;
      const nowhere: IByteSink = {
        write: (chunk) => {
          total += chunk.length;
          writes++;
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      };
      let mem = memory();
      let t = performance.now();
      const payload = await write(nowhere, SECONDS, IMAGE, mem.sample);
      let ms = performance.now() - t;
      say(
        `écriture, cible nulle : ${mib(total)} Mio en ${ms.toFixed(0)} ms = ${(total / MIB / (ms / 1000)).toFixed(0)} Mio/s ; ${writes} écritures ; surcoût du conteneur ${(((total - payload) / payload) * 100).toFixed(3)} % ; ${mem.peak()}`,
      );

      // 2. Écriture vers un fichier.
      const path = join(TMP, "written.mp4");
      mem = memory();
      t = performance.now();
      await write(
        fileByteSink(await open(path, "w")),
        SECONDS,
        IMAGE,
        mem.sample,
      );
      ms = performance.now() - t;
      const size = statSync(path).size;
      say(
        `écriture, fichier : ${mib(size)} Mio en ${ms.toFixed(0)} ms = ${(size / MIB / (ms / 1000)).toFixed(0)} Mio/s ; ${mem.peak()}`,
      );

      // 3. Lecture du fichier, par taille de fenêtre.
      for (const windowBytes of [16, 64, 256, 1024].map((k) => k * 1024)) {
        const handle = await open(path, "r");
        const demuxer = new Mp4Demuxer(await fileByteSource(handle), {
          windowBytes,
        });
        mem = memory();
        t = performance.now();
        await demuxer.open();
        const opened = performance.now() - t;
        let bytes = 0;
        let n = 0;
        for await (const s of demuxer.samples()) {
          bytes += s.data.length;
          if (++n % 5000 === 0) mem.sample();
        }
        ms = performance.now() - t;
        say(
          `lecture, fichier fragmenté, fenêtre ${windowBytes / 1024} Kio : open ${opened.toFixed(1)} ms ; ${n} échantillons, ${mib(bytes)} Mio en ${ms.toFixed(0)} ms = ${(bytes / MIB / (ms / 1000)).toFixed(0)} Mio/s ; ${demuxer.reads} lectures ; ${mem.peak()}`,
        );
        await demuxer.close();
        await handle.close();
      }

      // 4. Sauts dans le fichier fragmenté (index `mfra`).
      const handle = await open(path, "r");
      const demuxer = new Mp4Demuxer(await fileByteSource(handle));
      await demuxer.open();
      const before = demuxer.reads;
      t = performance.now();
      for (let k = 0; k < 200; k++) {
        await demuxer.seek(((k * 7919) % (SECONDS * 10)) / 10);
        for await (const _ of demuxer.samples()) break;
      }
      ms = performance.now() - t;
      say(
        `saut + premier échantillon, fichier fragmenté : ${(ms / 200).toFixed(2)} ms en moyenne, ${((demuxer.reads - before) / 200).toFixed(1)} lectures par saut`,
      );
      await handle.close();
    },
  );

  it.skipIf(!FFMPEG)(
    "fichier progressif de 2 h : `open`, parcours, sauts",
    { timeout: 600_000 },
    async () => {
      const path = join(TMP, "two-hours.mp4");
      const made = spawnSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=64x64:r=25",
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:r=48000",
        "-t",
        "7200",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-g",
        "50",
        "-c:a",
        "aac",
        "-b:a",
        "32k",
        path,
      ]);
      if (made.status !== 0) throw new Error(made.stderr.toString());
      const size = statSync(path).size;

      for (const windowBytes of [16, 64, 256, 1024].map((k) => k * 1024)) {
        const handle = await open(path, "r");
        const demuxer = new Mp4Demuxer(await fileByteSource(handle), {
          windowBytes,
        });
        const mem = memory();
        let t = performance.now();
        const info = await demuxer.open();
        const opened = performance.now() - t;
        const afterOpen = demuxer.reads;
        mem.sample();
        const openPeak = mem.peak();
        t = performance.now();
        let bytes = 0;
        let n = 0;
        for await (const s of demuxer.samples()) {
          bytes += s.data.length;
          if (++n % 20000 === 0) mem.sample();
        }
        const ms = performance.now() - t;
        say(
          `2 h progressif (${mib(size)} Mio, moov en fin, ${info.durationS?.toFixed(0)} s), fenêtre ${windowBytes / 1024} Kio : open ${opened.toFixed(1)} ms en ${afterOpen} lectures (${openPeak}) ; parcours de ${n} échantillons, ${mib(bytes)} Mio en ${ms.toFixed(0)} ms = ${(n / (ms / 1000) / 1000).toFixed(0)} k échantillons/s, ${(bytes / MIB / (ms / 1000)).toFixed(0)} Mio/s ; ${demuxer.reads - afterOpen} lectures ; ${mem.peak()}`,
        );
        await handle.close();
      }

      const handle = await open(path, "r");
      const demuxer = new Mp4Demuxer(await fileByteSource(handle));
      await demuxer.open();
      const before = demuxer.reads;
      const t = performance.now();
      for (let k = 0; k < 200; k++) {
        await demuxer.seek((k * 7919) % 7200);
        for await (const _ of demuxer.samples()) break;
      }
      const ms = performance.now() - t;
      say(
        `saut + premier échantillon, 2 h progressif : ${(ms / 200).toFixed(2)} ms en moyenne, ${((demuxer.reads - before) / 200).toFixed(1)} lectures par saut`,
      );
      await handle.close();
    },
  );
});
