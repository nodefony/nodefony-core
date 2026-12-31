/**
 * Un flux de son sans conteneur (`format/audioStream.ts`, ADR
 * `0034-media-contrat.md`, D26) : trame à trame contre `ffprobe`, sur des flux
 * d'encodeurs ; puis ce qu'un direct fait subir — arrivée au milieu, octets
 * perdus, morceaux de toute taille, fin brutale.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AudioStreamDemuxer,
  audioFrame,
} from "../src/format/audioStream";
import type { ISample } from "../src/format/core/types";
import { FFMPEG, ffprobePackets } from "./fixtures/ffprobe";

/** Le flux donné par morceaux de `size` octets, puis fini. */
const feed = (bytes: Uint8Array, size: number) => {
  let at = 0;
  return () => {
    const next = at < bytes.length ? bytes.slice(at, at + size) : null;
    at += size;
    return Promise.resolve(next);
  };
};
const readAll = async (bytes: Uint8Array, size = 4096) => {
  const demuxer = new AudioStreamDemuxer(feed(bytes, size));
  const info = await demuxer.open();
  const samples: ISample[] = [];
  // Une vue : à copier avant la trame suivante.
  for await (const s of demuxer.samples())
    samples.push({ ...s, data: s.data.slice() });
  return { info, samples };
};
const CASES = [
  ["aac", "48000", "2", ["-c:a", "aac", "-b:a", "128k", "-f", "adts"]],
  ["aac", "22050", "1", ["-c:a", "aac", "-b:a", "32k", "-f", "adts"]],
  ["mp3", "44100", "2", ["-c:a", "libmp3lame", "-b:a", "128k"]],
  ["mp3", "48000", "1", ["-c:a", "libmp3lame", "-q:a", "4"]],
  ["mp3", "24000", "2", ["-c:a", "libmp3lame", "-b:a", "64k"]],
  ["mp3", "11025", "1", ["-c:a", "libmp3lame", "-b:a", "16k"]],
] as const;

describe.skipIf(!FFMPEG)("flux de son, contre ffprobe", () => {
  let dir = "";
  const path = (i: number): string =>
    join(dir, `${String(i)}.${CASES[i]?.[0] ?? ""}`);
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "nodefony-flux-"));
    CASES.forEach(([, rate, channels, args], i) => {
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `sine=440:sample_rate=${rate}:duration=3`,
        "-ac",
        channels,
        "-ar",
        rate,
        ...args,
        ...["-id3v2_version", "0", "-write_xing", "0"].slice(
          args[1] === "aac" ? 4 : 0,
        ),
        path(i),
      ]);
    });
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(
    CASES.map(([codec, rate, channels], i) => ({ codec, rate, channels, i })),
  )(
    "$codec $rate Hz, $channels canal(aux) : les mêmes trames",
    async ({ codec, rate, channels, i }) => {
      const bytes = new Uint8Array(readFileSync(path(i)));
      const { info, samples } = await readAll(bytes);
      const [track] = info.tracks;
      if (track?.kind !== "audio") throw new Error("piste");
      expect(track.config).toMatchObject({
        codec: codec === "mp3" ? "mp3" : "mp4a.40.2",
        sampleRate: Number(rate),
        numberOfChannels: Number(channels),
      });
      const packets = ffprobePackets(path(i));
      const head = codec === "aac" ? 7 : 0;
      expect(samples.map((s) => s.data.length + head)).toEqual(
        packets.map((p) => p.size),
      );
      // Bout à bout, dans l'horloge du son.
      const step = samples[0]?.durationTicks ?? 0;
      expect(samples.map((s) => s.pts)).toEqual(
        samples.map((_, n) => n * step),
      );
      expect((samples.length * step) / Number(rate)).toBeCloseTo(3, 0);
    },
  );

  it("la taille des morceaux reçus ne change rien", async () => {
    for (const i of [0, 3]) {
      const bytes = new Uint8Array(readFileSync(path(i))).slice(0, 20_000);
      const { samples } = await readAll(bytes);
      for (const size of [1, 7, 333, 20_000])
        expect((await readAll(bytes, size)).samples, String(size)).toEqual(
          samples,
        );
    }
  });

  it("arrivé au milieu, ou des octets perdus : il se recale sur une vraie trame", async () => {
    for (const i of [0, 2]) {
      const bytes = new Uint8Array(readFileSync(path(i)));
      const whole = (await readAll(bytes)).samples.map((s) => s.data.join());
      const late = (await readAll(bytes.slice(1001))).samples;
      expect(late.length).toBeGreaterThan(whole.length - 6);
      const cut = 9000;
      const torn = new Uint8Array([
        ...bytes.subarray(0, cut),
        ...bytes.subarray(cut + 777),
      ]);
      const kept = (await readAll(torn)).samples;
      expect(kept.length).toBeGreaterThan(whole.length - 8);
      // La trame coupée peut passer, abîmée ; aucune autre.
      const known = new Set(whole);
      for (const list of [late, kept])
        expect(
          list.filter((s) => !known.has(s.data.join())).length,
        ).toBeLessThanOrEqual(1);
    }
  });

  it("une étiquette ID3v2 de 200 Kio en tête est passée", async () => {
    const bytes = new Uint8Array(readFileSync(path(2)));
    const size = 200_000;
    const tag = new Uint8Array(10 + size).fill(0xff);
    tag.set([0x49, 0x44, 0x33, 4, 0, 0]);
    tag.set(
      [(size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127],
      6,
    );
    const tagged = new Uint8Array([...tag, ...bytes]);
    for (const n of [9, 4096])
      expect((await readAll(tagged, n)).samples.length).toBe(
        (await readAll(bytes)).samples.length,
      );
  });

  it("un flux qui change de réglage est refusé, jamais mal lu", async () => {
    const both = new Uint8Array([
      ...readFileSync(path(0)),
      ...readFileSync(path(1)),
    ]);
    await expect(readAll(both)).rejects.toMatchObject({
      reason: "unsupported",
    });
  });
});

describe("flux de son, ce qui n'en est pas un", () => {
  it("du bruit : refusé au bout de 64 Kio, ou à la fin", async () => {
    let seed = 1;
    const noise = Uint8Array.from({ length: 200_000 }, () => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed & 255;
    });
    await expect(readAll(noise)).rejects.toMatchObject({ reason: "signature" });
    await expect(readAll(noise.slice(0, 5000))).rejects.toMatchObject({
      reason: "truncated",
    });
    await expect(readAll(new Uint8Array(0))).rejects.toMatchObject({
      reason: "truncated",
    });
  });
  it("aucun en-tête quelconque ne donne une trame vide ou sans fréquence", () => {
    const head = new Uint8Array(7);
    head[0] = 0xff;
    for (let a = 0xe0; a < 0x100; a++)
      for (let b = 0; b < 256; b++)
        for (const c of [0, 0x40, 0x80, 0xc0, 0x43]) {
          head.set([a, b, c, 0x20, 0x20], 1);
          const f = audioFrame(head, 0);
          if (f === null) continue;
          expect(f.size).toBeGreaterThan(f.head);
          expect(f.sampleRate).toBeGreaterThan(0);
        }
  });
  it("fermé pendant qu'il attend : il finit, sans rien rendre", async () => {
    let give = (_: Uint8Array | null): void => undefined;
    const demuxer = new AudioStreamDemuxer(
      () =>
        new Promise((r) => {
          give = r;
        }),
    );
    const opening = expect(demuxer.open()).rejects.toMatchObject({
      reason: "state",
    });
    await demuxer.close();
    give(null);
    await opening;
    await expect(demuxer.seek()).rejects.toMatchObject({ reason: "seek" });
  });
});
