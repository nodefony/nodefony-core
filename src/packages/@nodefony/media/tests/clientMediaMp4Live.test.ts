/**
 * Le direct en fMP4 lu au fil des ajouts (`LiveMp4Demuxer`) : ce qu'un
 * lecteur MSE donne à son `SourceBuffer` — initialisation, puis fragments
 * avec leur `timestampOffset` (W3C MSE §3.5.8). Les fragments viennent de
 * ffmpeg (AAC, 1 s par fragment), découpés ici boîte par boîte.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ISample } from "../src/format/core/types";
import { viewOf } from "../src/format/core/bytes";
import { boxes } from "../src/format/mp4/boxes";
import { LiveMp4Demuxer } from "../src/format/mp4/live";
import { FFMPEG } from "./fixtures/ffprobe";

// Sans ffmpeg, toute la suite saute et `afterAll` ne passe pas : rien à créer.
const TMP = FFMPEG ? mkdtempSync(join(tmpdir(), "media-live-")) : "";
afterAll(() => {
  if (TMP !== "") rmSync(TMP, { recursive: true, force: true });
});

interface ICut {
  readonly init: Uint8Array;
  readonly fragments: readonly Uint8Array[];
}

/** Un AAC fragmenté (1 s par fragment), coupé en initialisation + `moof`/`mdat`. */
const fragmented = (name: string, channels: number, seconds: number): ICut => {
  const file = join(TMP, `${name}.mp4`);
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
    "-ac",
    String(channels),
    "-c:a",
    "aac",
    "-b:a",
    "96k",
    "-f",
    "mp4",
    "-movflags",
    "frag_keyframe+empty_moov+default_base_moof",
    "-frag_duration",
    "1000000",
    file,
  ]);
  const bytes = new Uint8Array(readFileSync(file));
  const list = [...boxes(viewOf(bytes), 0, bytes.length, 0)];
  const moov = list.findIndex((b) => b.type === "moov");
  const initEnd = list[moov]?.end ?? 0;
  const fragments: Uint8Array[] = [];
  let moof = -1;
  for (const b of list)
    if (b.type === "moof") moof = b.start;
    else if (b.type === "mdat" && moof >= 0) {
      fragments.push(bytes.subarray(moof, b.end));
      moof = -1;
    }
  return { init: bytes.subarray(0, initEnd), fragments };
};

/** Tout ce que rend l'itérateur jusqu'à `close()`, appelé après `settle` ms. */
const collect = async (d: LiveMp4Demuxer, settle = 20): Promise<ISample[]> => {
  const out: ISample[] = [];
  setTimeout(() => void d.close(), settle);
  for await (const s of d.samples()) out.push(s);
  return out;
};

/** Les `n` prochains échantillons d'un itérateur. */
const take = async (
  iter: AsyncIterator<ISample>,
  n: number,
): Promise<ISample[]> => {
  const out: ISample[] = [];
  while (out.length < n) {
    const r = await iter.next();
    if (r.done === true) break;
    out.push(r.value);
  }
  return out;
};

describe.skipIf(!FFMPEG)("LiveMp4Demuxer : le direct au fil des ajouts", () => {
  let stereo: ICut;
  let mono: ICut;
  beforeAll(() => {
    stereo = fragmented("stereo", 2, 6);
    mono = fragmented("mono", 1, 2);
  });

  it("la fixture : une initialisation et des fragments d'environ 1 s", () => {
    expect(stereo.fragments.length).toBeGreaterThanOrEqual(5);
    expect(String.fromCharCode(...stereo.init.subarray(4, 8))).toBe("ftyp");
    for (const f of stereo.fragments)
      expect(String.fromCharCode(...f.subarray(4, 8))).toBe("moof");
  });

  it("instants de l'élément = instant + décalage, rebasés à la seconde entière du premier", async () => {
    const d = new LiveMp4Demuxer();
    expect(await d.append(stereo.init)).toBe("init");
    for (const f of stereo.fragments)
      expect(await d.append(f, 1000.5)).toBe("media");
    const info = await d.open();
    const track = info.tracks[0];
    expect(track?.kind).toBe("audio");
    expect(track?.durationTicks).toBeNull();
    expect(track?.kind === "audio" ? track.delay : "x").toBeNull();
    expect(info.durationS).toBeNull();
    expect(d.base).toBe(1000);
    const all = await collect(d);
    const scale = track?.timescale ?? 1;
    expect((all[0]?.pts ?? 0) / scale).toBeCloseTo(0.5, 4);
    expect(all.length).toBeGreaterThan(5 * 46);
  });

  it("rend tout dans l'ordre, sans trou ni doublon, et attend la suite", async () => {
    const d = new LiveMp4Demuxer();
    await d.append(stereo.init);
    await d.append(stereo.fragments[0] ?? new Uint8Array(), 1000.5);
    const info = await d.open();
    const scale = info.tracks[0]?.timescale ?? 1;
    const iter = d.samples();
    const first = await take(iter, 1);
    // Le premier échantillon : instant 0 du fichier + 1000,5 − base 1000.
    expect((first[0]?.pts ?? 0) / scale).toBeCloseTo(0.5, 4);
    // La suite n'est pas là : l'itérateur attend l'ajout.
    let got: ISample[] | null = null;
    const pending = take(iter, 60).then((s) => (got = s));
    await new Promise((r) => setTimeout(r, 20));
    const before = got;
    for (const f of stereo.fragments.slice(1)) await d.append(f, 1000.5);
    await pending;
    expect(before).toBeNull();
    const list = [...first, ...(got ?? [])];
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1];
      const b = list[i];
      expect((b?.pts ?? 0) - (a?.pts ?? 0)).toBe(a?.durationTicks);
    }
    await d.close();
    // `close` finit l'itération.
    expect((await iter.next()).done).toBe(true);
  });

  it("un fragment ajouté deux fois remplace le premier (MSE), sans doublon", async () => {
    const d = new LiveMp4Demuxer();
    await d.append(stereo.init);
    const f1 = stereo.fragments[1] ?? new Uint8Array();
    await d.append(stereo.fragments[0] ?? new Uint8Array());
    await d.append(f1);
    const once = d.span;
    const reference = new LiveMp4Demuxer();
    await reference.append(stereo.init);
    await reference.append(stereo.fragments[0] ?? new Uint8Array());
    await reference.append(f1);
    await d.append(f1);
    expect(d.span).toEqual(once);
    const twice = await collect(d);
    const single = await collect(reference);
    expect(twice.map((x) => x.pts)).toEqual(single.map((x) => x.pts));
  });

  it("seek : l'itérateur suivant part du dernier point d'accès ≤ l'instant", async () => {
    const d = new LiveMp4Demuxer();
    await d.append(stereo.init);
    for (const f of stereo.fragments) await d.append(f, 20);
    const info = await d.open();
    const scale = info.tracks[0]?.timescale ?? 1;
    const at = await d.seek(3);
    expect(at).toBeLessThanOrEqual(3);
    expect(at).toBeGreaterThan(3 - 1024 / 48000 - 1e-6);
    const [s] = await take(d.samples(), 1);
    expect((s?.pts ?? 0) / scale).toBeCloseTo(at, 4);
  });

  it("la mémoire du direct est bornée (retainS)", async () => {
    const d = new LiveMp4Demuxer({ retainS: 2 });
    await d.append(stereo.init);
    for (const f of stereo.fragments) await d.append(f);
    const [from, to] = d.span ?? [0, 0];
    expect(to - from).toBeLessThan(2 + 1.1);
    expect(to).toBeGreaterThan(5.9);
  });

  it("ce qui reste à jouer n'est jamais oublié, si loin que le lecteur ait chargé", async () => {
    let played = 10;
    const d = new LiveMp4Demuxer({ retainS: 1, playedS: () => played });
    await d.append(stereo.init);
    for (const f of stereo.fragments) await d.append(f, 10);
    expect(d.span?.[0]).toBeLessThan(0.1);
    // L'endroit joué avance : ce qui est loin derrière part au prochain ajout.
    played = 14;
    await d.append(stereo.fragments.at(-1) ?? new Uint8Array(), 10);
    expect(d.span?.[0]).toBeGreaterThan(2.9);
    expect(d.span?.[0]).toBeLessThan(3.1);
  });

  it("un saut plus loin que le reçu ne franchit pas le trou : il attend la suite", async () => {
    const d = new LiveMp4Demuxer();
    await d.append(stereo.init);
    const [first] = stereo.fragments;
    if (first === undefined) throw new Error("aucun fragment");
    await d.append(first);
    expect(await d.seek(40)).toBe(40);
    const next = take(d.samples(), 1);
    await d.append(first, 40);
    const [s] = await next;
    expect((s?.pts ?? 0) / 48_000).toBeGreaterThanOrEqual(39.99);
    // Et de part et d'autre du trou, chacun sa suite.
    expect(await d.seek(0.5)).toBeLessThanOrEqual(0.5);
    expect(await d.seek(20)).toBe(20);
    expect(await d.seek(40.5)).toBeGreaterThan(40.4);
  });

  it("flush retire une plage, en instants de l'élément", async () => {
    const d = new LiveMp4Demuxer();
    await d.append(stereo.init);
    for (const f of stereo.fragments) await d.append(f, 10);
    d.flush(13, 100);
    const [, to] = d.span ?? [0, 0];
    expect(to + (d.base ?? 0)).toBeLessThanOrEqual(13 + 1024 / 48000);
  });

  it("une nouvelle initialisation : la même se suit, une autre configuration se refuse", async () => {
    const d = new LiveMp4Demuxer();
    expect(await d.append(stereo.init)).toBe("init");
    expect(await d.append(stereo.init)).toBe("same-init");
    expect(await d.append(mono.init)).toBe("reconfigure");
  });

  it("un fragment avant toute initialisation est ignoré ; keep écarte les pistes non lues", async () => {
    const d = new LiveMp4Demuxer({ keep: (t) => t.kind === "video" });
    expect(await d.append(stereo.fragments[0] ?? new Uint8Array())).toBe(
      "skipped",
    );
    await d.append(stereo.init);
    await d.append(stereo.fragments[0] ?? new Uint8Array());
    expect(d.span).toBeNull();
  });
});
