/**
 * Le relais du direct au banc (ADR `0035-media-lecteur-generique.md`, § d, « Le
 * direct », livraison 1) : de VRAIS encodeurs écrivent un direct en temps
 * réel (ffmpeg `-re`), le relais de la lib le lit dans leur dossier, le
 * lecteur de la lib le lit dans Chrome.
 *
 * DÉCOR
 * - « régie » : le cahier des charges d'une régie — vidéo progressive, GOP
 *   fermé d'une image clé toutes les 2 s, deux langues (`fr` 440 Hz, `en`
 *   880 Hz) en AAC-LC 128 kb/s, manifeste principal. Doit traverser le relais
 *   SANS rattrapage : octets inchangés, arrivée comprise.
 * - « tv » : une diffusion synthétique — vidéo entrelacée (images entières),
 *   GOP ouvert, une seule liste.
 * - « paff » : l'extrait réel en trames séparées ({@link PAFF_SAMPLE_ENV}),
 *   copié en boucle, et sa variante ré-encodée par un second encodeur — le
 *   `reencode` de l'application. Sans extrait, ces cas sont sautés et le
 *   disent.
 *
 * Ne tourne que si Chrome et ffmpeg sont là ; `NODEFONY_CHROME_REQUIRED=1`
 * fait d'une absence un échec.
 */
import {
  judgeTime,
  watchMachine,
  type IMachineLoad,
  type IMachineWitness,
} from "./machineWitness";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countSegments } from "../src/format/hls";
import { createHlsLiveRelay } from "../src/server";
import type { IHlsLiveRelay, ILiveSource } from "../src/server";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import {
  PAFF_SAMPLE_ENV,
  bundleIife,
  hasFfmpeg,
  openBenchPage,
  serve,
  type IBench,
} from "./playerBench";

/** Durée de vie maximale d'un encodeur : un oubli ne laisse pas tourner ffmpeg. */
const ENCODER_S = 180;
const READY_SEGMENTS = 2;

/** Un encodeur en temps réel, dans son dossier. */
function encoder(dir: string, args: readonly string[]): ChildProcess {
  mkdirSync(dir, { recursive: true });
  return spawn("ffmpeg", ["-v", "error", "-y", ...args], {
    cwd: dir,
    stdio: "ignore",
  });
}

/** HLS en direct : fenêtre glissante, segments effacés, écrits par renommage. */
const LIVE_HLS = [
  "-f",
  "hls",
  "-hls_time",
  "2",
  "-hls_list_size",
  "6",
  "-hls_flags",
  "delete_segments+temp_file+independent_segments",
];

const REGIE = [
  "-re",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=640x360:rate=25",
  "-re",
  "-f",
  "lavfi",
  "-i",
  "sine=f=440:sample_rate=48000",
  "-re",
  "-f",
  "lavfi",
  "-i",
  "sine=f=880:sample_rate=48000",
  "-t",
  String(ENCODER_S),
  "-map",
  "0:v",
  "-map",
  "1:a",
  "-map",
  "2:a",
  "-c:v",
  "libx264",
  "-preset",
  "ultrafast",
  "-g",
  "50",
  "-keyint_min",
  "50",
  "-sc_threshold",
  "0",
  "-flags",
  "+cgop",
  "-pix_fmt",
  "yuv420p",
  "-c:a",
  "aac",
  "-b:a",
  "128k",
  ...LIVE_HLS,
  "-hls_segment_filename",
  "%v_%05d.ts",
  "-var_stream_map",
  "v:0,agroup:aud,name:video a:0,agroup:aud,language:fr,name:fr,default:yes a:1,agroup:aud,language:en,name:en",
  "-master_pl_name",
  "master.m3u8",
  "%v.m3u8",
];

const TV = [
  "-re",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=720x576:rate=25",
  "-re",
  "-f",
  "lavfi",
  "-i",
  "sine=f=440:sample_rate=48000",
  "-t",
  String(ENCODER_S),
  "-c:v",
  "libx264",
  "-preset",
  "ultrafast",
  "-g",
  "50",
  "-flags",
  "+ildct+ilme",
  "-x264-params",
  "tff=1:open-gop=1",
  "-pix_fmt",
  "yuv420p",
  "-c:a",
  "aac",
  "-b:a",
  "64k",
  ...LIVE_HLS,
  "-hls_segment_filename",
  "tv_%05d.ts",
  "live.m3u8",
];

const paffCopy = (sample: string): string[] => [
  "-re",
  "-stream_loop",
  "-1",
  "-i",
  sample,
  "-t",
  String(ENCODER_S),
  "-map",
  "0:v:0",
  "-map",
  "0:a:0?",
  "-c",
  "copy",
  ...LIVE_HLS,
  "-hls_segment_filename",
  "paff_%05d.ts",
  "live.m3u8",
];

const paffReencoded = (sample: string): string[] => [
  "-re",
  "-stream_loop",
  "-1",
  "-i",
  sample,
  "-t",
  String(ENCODER_S),
  "-map",
  "0:v:0",
  "-map",
  "0:a:0?",
  "-vf",
  "yadif,scale=1024:576",
  "-c:v",
  "libx264",
  "-preset",
  "veryfast",
  "-g",
  "50",
  "-keyint_min",
  "50",
  "-sc_threshold",
  "0",
  "-pix_fmt",
  "yuv420p",
  "-c:a",
  "aac",
  "-b:a",
  "128k",
  ...LIVE_HLS,
  "-hls_segment_filename",
  "r_%05d.ts",
  "live.m3u8",
];

/** Le dossier d'un encodeur, vu par le relais : ce que l'application fournit. */
const folder = (dir: string, playlist: string): ILiveSource => ({
  playlist,
  read: (name) => readFile(join(dir, name)).catch(() => null),
});

/** Les images qu'une lecture doit montrer de plus pour être dite « en marche ». */
const ADVANCE = 20;

/** Le banc côté page : un lecteur sur une URL de direct, sa première image, ses langues. */
const HARNESS = `
globalThis.live = {
  async play(url, paff) {
    const video = document.createElement("video");
    video.muted = true; video.playsInline = true; video.width = 320; video.height = 180;
    document.body.append(video);
    const player = NodefonyPlayer.createPlayer(video, {
      source: { url, live: true, entry: true },
      ...(paff ? { paff } : {}),
    });
    try {
      const ms = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("pas d'image en 60 s")), 60000);
        player.on("firstframe", (e) => { clearTimeout(timer); resolve(e.ms); });
        player.on("error", (e) => { clearTimeout(timer); reject(new Error(e.reason + " " + e.detail)); });
      });
      const frames = () => video.getVideoPlaybackQuality().totalVideoFrames;
      const f0 = frames(), t0 = performance.now();
      // Les images avancent : ${ADVANCE} de plus, ATTENDUES (60 s de patience) ;
      // le temps qu'elles ont pris est une mesure, jugée à part.
      while (frames() - f0 < ${ADVANCE}) {
        if (performance.now() - t0 > 60000) throw new Error("les images n'avancent pas : " + (frames() - f0) + " en 60 s");
        await new Promise((r) => setTimeout(r, 20));
      }
      return {
        ms,
        advanced: frames() - f0,
        advanceMs: performance.now() - t0,
        langs: player.state.audioTracks.map((t) => t.lang),
      };
    } finally {
      player.destroy();
      video.remove();
    }
  },
};
true;
`;

const lookup = findChrome();
const paffSample = process.env[PAFF_SAMPLE_ENV] ?? null;
if (paffSample !== null && !existsSync(paffSample))
  throw new Error(
    `${PAFF_SAMPLE_ENV}=${paffSample} : fichier introuvable — donner le chemin d'un extrait réel en trames séparées.`,
  );
const runnable = lookup.path !== null && hasFfmpeg();
const why = lookup.path === null ? lookup.reason : "ffmpeg introuvable";

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  Relais du direct au banc Chrome : tests SAUTÉS, le relais n'est PAS vérifié — ${why}.\n`,
  );
if (runnable && paffSample === null)
  console.warn(
    `\n⚠  Relais du direct au banc Chrome : cas PAFF SAUTÉS — ${PAFF_SAMPLE_ENV} ne désigne aucun extrait réel en trames séparées.\n`,
  );

if (!runnable && lookup.required)
  describe("relais du direct au banc Chrome", () => {
    it(`Chrome et ffmpeg sont exigés (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(why);
    });
  });

describe.skipIf(!runnable)(
  runnable
    ? "relais du direct au banc Chrome (vrais encodeurs, hls.js réel)"
    : `relais du direct au banc Chrome — SAUTÉ : ${why}`,
  () => {
    let chrome: IHeadlessChrome | null = null;
    let bench: IBench | null = null;
    let relay: IHlsLiveRelay | null = null;
    let workdir = "";
    let machine: IMachineWitness | null = null;
    const encoders: ChildProcess[] = [];
    /** Les adresses demandées par la page. */
    const asked: string[] = [];
    const measures: string[] = [];
    const measure = (line: string) => measures.push(line);
    const dir = (name: string) => join(workdir, name);

    const page = <T>(expression: string, timeoutMs?: number): Promise<T> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<T>(expression, timeoutMs);
    };
    /**
     * Lit un direct à travers le relais. La source est d'abord ATTENDUE (le
     * relais ne répond que quand l'encodeur a ses segments) : la première
     * image mesure alors le lecteur et le relais, pas le démarrage de
     * l'encodeur — qui dépend de la machine, et de ce que les tests d'avant
     * ont déjà attendu.
     */
    const play = async (id: string, paff?: string) => {
      const query = paff === undefined ? {} : { paff };
      expect((await respond(id, "index.m3u8", query)).status).toBe(200);
      if (machine === null) throw new Error("témoin de charge absent");
      const from = await machine.mark();
      const r = await page<{
        ms: number;
        advanced: number;
        advanceMs: number;
        langs: string[];
      }>(
        `live.play(${JSON.stringify(`${bench?.origin ?? ""}/relay/${id}/index.m3u8`)}, ${JSON.stringify(paff ?? null)})`,
        150_000,
      );
      return { ...r, load: await machine.since(from) };
    };
    /** Les deux critères de temps réel d'une lecture, tenus si la machine était libre. */
    const judged = (
      what: string,
      r: { ms: number; advanceMs: number; load: IMachineLoad },
    ): string => {
      judgeTime(`${what} : première image`, r.ms, 3000, r.load);
      return judgeTime(
        `${what} : ${ADVANCE} images de plus`,
        r.advanceMs,
        2000,
        r.load,
      );
    };
    const respond = (id: string, file: string, query = {}) => {
      if (relay === null) throw new Error("relais absent");
      return relay.respond(id, file, query);
    };
    const asText = (body: Uint8Array | string) =>
      typeof body === "string" ? body : new TextDecoder().decode(body);
    /** Le dernier segment d'une liste. */
    const lastSegment = (list: string) =>
      list
        .split("\n")
        .findLast((l) => l.trim() !== "" && !l.startsWith("#"))
        ?.split("?")[0] ?? "";

    beforeAll(async () => {
      workdir = mkdtempSync(join(tmpdir(), "nodefony-live-"));
      encoders.push(encoder(dir("regie"), REGIE), encoder(dir("tv"), TV));
      if (paffSample !== null)
        encoders.push(
          encoder(dir("paff"), paffCopy(paffSample)),
          encoder(dir("paff-r"), paffReencoded(paffSample)),
        );
      const sources: Record<string, ILiveSource> = {
        regie: folder(dir("regie"), "master.m3u8"),
        tv: folder(dir("tv"), "live.m3u8"),
        paff: folder(dir("paff"), "live.m3u8"),
      };
      relay = createHlsLiveRelay({
        open: (id) => Promise.resolve(sources[id] ?? null),
        reencode: () => Promise.resolve(folder(dir("paff-r"), "live.m3u8")),
        readySegments: READY_SEGMENTS,
        readyMs: 30_000,
      });
      const r = relay;
      bench = await serve(workdir, (request) => {
        asked.push(request.url);
        return r.handle(request);
      });
      const code = await bundleIife(
        fileURLToPath(
          new URL("../src/web/player/index.ts", import.meta.url),
        ),
        "NodefonyPlayer",
      );
      chrome = await launchChrome(lookup.path ?? "", [
        "--autoplay-policy=no-user-gesture-required",
      ]);
      await openBenchPage(chrome, bench.origin);
      await page(code);
      await page(HARNESS);
      machine = await watchMachine(chrome, "Relais du direct au banc Chrome");
    }, 180_000);

    afterAll(async () => {
      for (const e of encoders) e.kill("SIGKILL");
      await machine?.close();
      await chrome?.close();
      await bench?.close();
      if (workdir !== "") rmSync(workdir, { recursive: true, force: true });
      if (measures.length > 0)
        console.log(
          `\nRelais du direct au banc Chrome — mesures :\n  ${measures.join("\n  ")}\n`,
        );
    });

    it(
      "régie : la première réponse part quand la vidéo a ses segments ; segments servis octet pour octet, arrivée comprise",
      { timeout: 240_000 },
      async () => {
        const t0 = Date.now();
        const index = await respond("regie", "index.m3u8");
        const waited = Date.now() - t0;
        expect(index.status).toBe(200);
        // Au moment de la réponse, la vidéo avait ses segments.
        const video = await readFile(join(dir("regie"), "video.m3u8"), "utf8");
        expect(countSegments(video)).toBeGreaterThanOrEqual(READY_SEGMENTS);
        expect(asText(index.body)).toContain('LANGUAGE="en"');
        // Le segment le plus récent : relu sur le disque, comparé.
        const name = lastSegment(video);
        const disk = await readFile(join(dir("regie"), name));
        for (const query of [{}, { entry: "1" }]) {
          const r = await respond("regie", name, query);
          expect(r.status).toBe(200);
          expect(Buffer.from(r.body as Uint8Array).equals(disk)).toBe(true);
        }
        measure(
          `régie : première réponse après ${waited} ms d'attente des segments ; ${name} servi octet pour octet (${disk.length} octets), arrivée comprise`,
        );
      },
    );

    it(
      "régie, lue par le lecteur à travers le relais : première image, les images avancent, deux langues",
      { timeout: 240_000 },
      async () => {
        const r = await play("regie");
        expect(r.advanced).toBeGreaterThanOrEqual(ADVANCE);
        expect(r.langs).toEqual(["fr", "en"]);
        measure(
          `régie en direct : première image ${r.ms} ms, ${r.advanced} images en ${r.advanceMs.toFixed(0)} ms, langues ${r.langs.join(", ")} — ${judged("régie en direct", r)}`,
        );
      },
    );

    it(
      "diffusion synthétique (entrelacée, GOP ouvert, une seule liste), lue à travers le relais",
      { timeout: 240_000 },
      async () => {
        const list = asText((await respond("tv", "index.m3u8")).body);
        const name = lastSegment(list);
        const disk = await readFile(join(dir("tv"), name));
        const entry = await respond("tv", name, { entry: "1" });
        const touched = !Buffer.from(entry.body as Uint8Array).equals(disk);
        asked.length = 0;
        const r = await play("tv");
        // hls.js réel : le premier segment est demandé en arrivée, avec l'instant visé.
        const first = asked.find((u) => new URL(u).pathname.endsWith(".ts"));
        expect(first).toMatch(/[?&]entry=1&at=\d+$/);
        expect(r.advanced).toBeGreaterThanOrEqual(ADVANCE);
        measure(
          `diffusion synthétique en direct : première image ${r.ms} ms, ${r.advanced} images en ${r.advanceMs.toFixed(0)} ms ; segment d'arrivée ${touched ? "réparé" : "intact"} — ${judged("diffusion synthétique en direct", r)}`,
        );
      },
    );

    describe.skipIf(paffSample === null)(
      paffSample === null
        ? `PAFF — SAUTÉ : ${PAFF_SAMPLE_ENV} absent`
        : "PAFF : extrait réel, copié en direct",
      () => {
        it(
          "`paff=none` : la variante ré-encodée, lue ; une capacité qui lit les trames : la copie",
          { timeout: 240_000 },
          async () => {
            const none = asText(
              (await respond("paff", "index.m3u8", { paff: "none" })).body,
            );
            expect(none).toContain("r_");
            const copy = asText(
              (await respond("paff", "index.m3u8", { paff: "native" })).body,
            );
            expect(copy).toContain("paff_");
            const r = await play("paff", "none");
            expect(r.advanced).toBeGreaterThanOrEqual(ADVANCE);
            measure(
              `PAFF en direct, \`paff=none\` : variante servie, première image ${r.ms} ms, ${r.advanced} images en ${r.advanceMs.toFixed(0)} ms`,
            );
          },
        );
      },
    );
  },
);
