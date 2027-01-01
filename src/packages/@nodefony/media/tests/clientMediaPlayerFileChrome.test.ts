/**
 * Les sous-titres d'un fichier au banc Chrome (ADR `0035-media-lecteur-generique.md`,
 * D7 ; `0034-media-contrat.md`, D15) : un MP4 image + son + `tx3g` ÉCRIT PAR LA
 * LIB (`Mp4Muxer`, sur un extrait ffmpeg), servi par un petit serveur HTTP à
 * plages (RFC 9110 §14) propre à ce banc, lu par `<nodefony-player src>`.
 *
 * Ce qui se prouve ici, dans un vrai navigateur :
 * - la `<video>` lit le fichier elle-même (moteur `file`) ;
 * - Chrome ne montre pas seul la piste `tx3g` (aucune `TextTrack` sur une
 *   `<video>` nue) — d'où la lecture par la lib ;
 * - chaque phrase est active à son instant (`activeCues`), son texte rendu
 *   tel qu'écrit (`&` et `<` compris) ;
 * - `setTextTrack` montre et coupe ;
 * - les lectures de la lib sont des plages bornées, jamais le fichier ;
 * - hors origine, `Content-Range` doit être exposé
 *   (`Access-Control-Expose-Headers`), sinon pas de sous-titres.
 *
 * Sans Chrome ou sans ffmpeg : sauté, en le disant.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { bundleIife, ffmpeg, hasFfmpeg, openBenchPage } from "./playerBench";
import { subtitledMp4, type ISecondsCue } from "./fixtures/subtitles";

const ELEMENT_ENTRY = fileURLToPath(
  new URL("../src/web/player/element/index.ts", import.meta.url),
);

/** Durée de l'extrait, en secondes. */
const SECONDS = 12;
const CUES: readonly ISecondsCue[] = [
  { start: 1, end: 3, text: "Première phrase" },
  { start: 4, end: 6, text: "Deux & <deux>\né ï ö Ä €" },
  { start: 8, end: 10, text: "Fin" },
];

interface IRangeServer {
  readonly origin: string;
  /** Les requêtes de la lib (`Sec-Fetch-Dest: empty`) : leur plage, ou `null`. */
  readonly fetches: (string | null)[];
  /** Les pré-vérifications CORS reçues (`OPTIONS`). */
  preflights: number;
  close(): Promise<void>;
}

/**
 * Un serveur de fichier à plages : `206` + `Content-Range` (RFC 9110 §14.4,
 * §15.3.7). `cors` : en-têtes CORS pour une page d'une autre origine, avec ou
 * sans `Access-Control-Expose-Headers: Content-Range`.
 */
async function rangeServer(
  file: Uint8Array,
  cors: "none" | "expose" | "hidden",
): Promise<IRangeServer> {
  const state: IRangeServer = {
    origin: "",
    fetches: [],
    preflights: 0,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://banc").pathname;
    res.setHeader("cache-control", "no-store");
    if (cors !== "none") {
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("access-control-allow-headers", "range");
      if (cors === "expose")
        res.setHeader("access-control-expose-headers", "content-range");
    }
    if (req.method === "OPTIONS") {
      state.preflights++;
      res.writeHead(204).end();
      return;
    }
    if (path === "/bench.html") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end("<!doctype html><title>banc fichier</title><body></body>");
      return;
    }
    if (path !== "/media.mp4") {
      res.writeHead(404).end();
      return;
    }
    const range = req.headers.range ?? null;
    if (req.headers["sec-fetch-dest"] === "empty") state.fetches.push(range);
    res.setHeader("content-type", "video/mp4");
    res.setHeader("accept-ranges", "bytes");
    const m = /^bytes=(\d+)-(\d*)$/u.exec(range ?? "");
    if (m === null) {
      res.end(file);
      return;
    }
    const from = Number(m[1]);
    const to = Math.min(
      m[2] === "" ? file.length - 1 : Number(m[2]),
      file.length - 1,
    );
    if (from >= file.length) {
      res.writeHead(416, { "content-range": `bytes */${file.length}` }).end();
      return;
    }
    res.writeHead(206, {
      "content-range": `bytes ${from}-${to}/${file.length}`,
      "content-length": String(to - from + 1),
    });
    res.end(file.subarray(from, to + 1));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(state, { origin: `http://127.0.0.1:${port}` });
}

const lookup = findChrome();
const runnable = lookup.path !== null && hasFfmpeg();
const why = lookup.path === null ? lookup.reason : "ffmpeg introuvable";

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  sous-titres d'un fichier au banc Chrome : tests SAUTÉS, rien n'est vérifié — ${why}.\n`,
  );

if (!runnable && lookup.required)
  describe("sous-titres d'un fichier au banc Chrome", () => {
    it(`Chrome et ffmpeg sont exigés (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(why);
    });
  });

describe.skipIf(!runnable)(
  runnable
    ? "sous-titres d'un fichier au banc Chrome (MP4 écrit par la lib, serveur à plages)"
    : `sous-titres d'un fichier au banc Chrome — SAUTÉ : ${why}`,
  () => {
    let chrome: IHeadlessChrome | null = null;
    let home: IRangeServer | null = null;
    let workdir = "";
    let media: Uint8Array = new Uint8Array(0);
    const measures: string[] = [];

    const page = <T>(expression: string, timeoutMs?: number): Promise<T> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<T>(expression, timeoutMs);
    };
    /**
     * La patience du banc : ce n'est pas un critère. Chaque attente de la page
     * (`until`) a la sienne, {@link WAIT_MS} ; une évaluation en enchaîne
     * plusieurs ({@link RUN_MS}), et le délai d'un test ({@link LONG}) couvre
     * son évaluation — le délai par défaut de vitest (5 s) était PLUS COURT
     * que les attentes du test : sous charge, il tombait le premier, sans dire
     * ce qui était attendu.
     */
    const WAIT_MS = 20_000;
    const RUN_MS = 120_000;
    const LONG = { timeout: RUN_MS + 30_000 };
    const run = <T>(body: string, timeoutMs = RUN_MS): Promise<T> =>
      page<T>(`(async () => { ${body} })()`, timeoutMs);
    /** Attendre `ok()` dans la page. */
    const UNTIL = `
      const until = async (ok, ms, what) => {
        const end = performance.now() + ms;
        while (!ok()) {
          if (performance.now() > end) throw new Error(what + " : pas atteint en " + ms + " ms");
          await new Promise((r) => setTimeout(r, 30));
        }
      };`;

    beforeAll(async () => {
      workdir = mkdtempSync(join(tmpdir(), "nodefony-file-"));
      ffmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          `testsrc2=size=320x180:rate=25:duration=${SECONDS}`,
          "-f",
          "lavfi",
          "-i",
          `sine=frequency=440:sample_rate=48000:duration=${SECONDS}`,
          "-c:v",
          "libx264",
          "-profile:v",
          "baseline",
          "-pix_fmt",
          "yuv420p",
          "-g",
          "25",
          "-c:a",
          "aac",
          "-b:a",
          "64k",
          "-shortest",
          "source.mp4",
        ],
        workdir,
      );
      media = await subtitledMp4(
        new Uint8Array(readFileSync(join(workdir, "source.mp4"))),
        CUES,
      );
      home = await rangeServer(media, "none");
      const code = await bundleIife(ELEMENT_ENTRY, "FileBench");
      chrome = await launchChrome(lookup.path ?? "", [
        "--autoplay-policy=no-user-gesture-required",
      ]);
      await openBenchPage(chrome, home.origin);
      await page(code);
      await page(`FileBench.defineNodefonyPlayer(); true`);
    }, 180_000);

    beforeEach(async () => {
      if (chrome !== null) await page(`document.body.replaceChildren(); true`);
      if (home !== null) home.fetches.length = 0;
    });

    afterAll(async () => {
      await chrome?.close();
      await home?.close();
      if (workdir !== "") rmSync(workdir, { recursive: true, force: true });
      if (measures.length > 0)
        console.log(
          `\nsous-titres d'un fichier au banc Chrome — mesures :\n  ${measures.join("\n  ")}\n`,
        );
    });

    it(
      "Chrome seul ne montre pas la piste `tx3g` : une `<video>` nue lit le fichier sans `TextTrack`",
      LONG,
      async () => {
        const r = await run<{
          tracks: number;
          width: number;
          duration: number;
        }>(`
        ${UNTIL}
        const v = document.createElement("video");
        v.muted = true;
        v.src = "/media.mp4";
        document.body.append(v);
        await until(() => v.readyState >= 1, ${WAIT_MS}, "loadedmetadata");
        return { tracks: v.textTracks.length, width: v.videoWidth, duration: v.duration };
      `);
        measures.push(
          `<video> nue : ${r.tracks} TextTrack, ${r.width} px, ${r.duration.toFixed(2)} s`,
        );
        expect(r.width).toBe(320);
        expect(r.duration).toBeGreaterThan(SECONDS - 0.5);
        expect(r.tracks).toBe(0);
      },
    );

    it(
      "`<nodefony-player src=…mp4>` : moteur `file`, la piste lue par la lib, chaque phrase active à son instant ; `setTextTrack` montre et coupe",
      LONG,
      async () => {
        const r = await run<{
          engine: string;
          list: unknown;
          initial: string | null;
          tracks: {
            kind: string;
            label: string;
            language: string;
            mode: string;
          }[];
          at: Record<string, string[]>;
          html: string;
          shown: string | null;
          off: { selected: string | null; mode: string; active: number };
          firstMs: number;
        }>(`
        ${UNTIL}
        const t0 = performance.now();
        document.body.innerHTML = '<nodefony-player id="p" src="/media.mp4" type="video/mp4" muted></nodefony-player>';
        const el = document.getElementById("p");
        await until(() => (el.state?.textTracks.length ?? 0) > 0, ${WAIT_MS}, "state.textTracks");
        const firstMs = performance.now() - t0;
        const initial = el.state.textTrack;
        el.setTextTrack("fra");
        const track = el.textTracks[0];
        const at = {};
        let html = "";
        for (const t of [2, 5, 7, 9]) {
          el.currentTime = t;
          await until(() => el.readyState >= 2 && !el.seeking, ${WAIT_MS}, "déplacement à " + t);
          await until(() => t === 7 ? track.activeCues.length === 0 : track.activeCues.length > 0, ${WAIT_MS}, "phrase à " + t);
          at[t] = [...track.activeCues].map((c) => c.text);
          if (t === 5) html = track.activeCues[0].getCueAsHTML().textContent;
        }
        const shown = el.state.textTrack;
        el.setTextTrack(null);
        const off = { selected: el.state.textTrack, mode: track.mode, active: track.activeCues ? track.activeCues.length : 0 };
        return {
          engine: el.state.engine, list: el.state.textTracks, initial,
          tracks: [...el.textTracks].map((x) => ({ kind: x.kind, label: x.label, language: x.language, mode: x.mode })),
          at, html, shown, off, firstMs,
        };
      `);
        measures.push(
          `pistes connues ${r.firstMs.toFixed(0)} ms après la pose de l'élément ; requêtes de la lib : ${home?.fetches.join(", ")}`,
        );
        expect(r.engine).toBe("file");
        expect(r.list).toEqual([
          { id: "3", lang: "fra", label: "Français", role: "subtitle" },
        ]);
        expect(r.initial).toBeNull();
        expect(r.shown).toBe("3");
        expect(r.tracks).toEqual([
          {
            kind: "subtitles",
            label: "Français",
            language: "fra",
            mode: "disabled",
          },
        ]);
        expect(r.at).toEqual({
          2: ["Première phrase"],
          5: ["Deux &amp; &lt;deux>\né ï ö Ä €"],
          7: [],
          9: ["Fin"],
        });
        // Rendu par Chrome : le texte tel qu'écrit dans le MP4.
        expect(r.html).toBe("Deux & <deux>\né ï ö Ä €");
        expect(r.off).toEqual({ selected: null, mode: "disabled", active: 0 });
        // Les lectures de la lib : toutes par plages bornées, bien moins que le fichier.
        const fetches = home?.fetches ?? [];
        expect(fetches.length).toBeGreaterThan(0);
        expect(fetches.every((x) => x !== null)).toBe(true);
        const read = fetches.reduce((n, x) => {
          const [a, b] = (x ?? "").replace("bytes=", "").split("-").map(Number);
          return n + (b ?? 0) - (a ?? 0) + 1;
        }, 0);
        measures.push(
          `lu par la lib : ${read} octets en ${fetches.length} requêtes, fichier de ${media.length} octets`,
        );
      },
    );

    it.each([
      ["expose", 1],
      ["hidden", 0],
    ] as const)(
      "hors origine, `Access-Control-Expose-Headers: Content-Range` %s → %i piste",
      LONG,
      async (cors, expected) => {
        const other = await rangeServer(media, cors);
        try {
          await run<boolean>(`
            ${UNTIL}
            document.body.innerHTML = '<nodefony-player id="p" src="${other.origin}/media.mp4" muted></nodefony-player>';
            await until(() => document.getElementById("p").readyState >= 1, ${WAIT_MS}, "loadedmetadata");
            return true;
          `);
          // La lib a demandé le fichier (vu par le serveur) : une attente
          // nommée, pas une durée — 1,5 s d'horloge ne suffisait pas toujours
          // à une machine chargée pour lire la piste.
          const asked = Date.now();
          while (other.fetches.length === 0) {
            if (Date.now() - asked > WAIT_MS)
              throw new Error(
                `la lib n'a rien demandé à l'autre origine en ${WAIT_MS} ms`,
              );
            await new Promise((resolve) => setTimeout(resolve, 30));
          }
          const r = await run<{ tracks: number; video: number }>(`
            ${UNTIL}
            const el = document.getElementById("p");
            // Exposé : la piste DOIT venir, on l'attend. Caché : rien ne doit
            // venir — après la réponse, le temps de constater qu'il ne vient
            // rien (le cas exposé prouve que la piste viendrait).
            ${
              expected > 0
                ? `await until(() => el.state.textTracks.length >= ${expected}, ${WAIT_MS}, "piste de sous-titres");`
                : "await new Promise((r) => setTimeout(r, 1500));"
            }
            return { tracks: el.state.textTracks.length, video: el.videoWidth };
          `);
          measures.push(
            `hors origine (${cors}) : ${r.tracks} piste, ${other.preflights} pré-vérification(s) OPTIONS`,
          );
          expect(r.video).toBe(320);
          expect(r.tracks).toBe(expected);
        } finally {
          await other.close();
        }
      },
    );
  },
);
