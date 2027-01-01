/**
 * Les sorties vers un écran au banc Chrome (ADR `0034-media-contrat.md`, D25,
 * étape 4 ; `media/web/screens`) : de vraies fenêtres, de vraies
 * `VideoFrame`, le vrai canvas.
 *
 * Ce banc ne juge que des COMPTES — dessins, images fermées, fenêtres,
 * documents, écouteurs — qui ne dépendent ni de la charge ni de
 * l'alimentation de la machine : aucune durée, aucun critère de temps réel.
 *
 * Deux écrans SIMULÉS (`--screen-info`) : le placement et le plein écran
 * délégué sont jugés sur eux ; un vrai écran externe reste à constater.
 *
 * Sans Chrome : sauté, en le disant.
 */
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { LIFE } from "./patience";
import { bundleIife, openBenchPage, serve, type IBench } from "./playerBench";

const entry = (path: string): string =>
  fileURLToPath(new URL(`../src/${path}`, import.meta.url));

const lookup = findChrome();
const runnable = lookup.path !== null;

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  sorties vers un écran au banc Chrome : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );

if (!runnable && lookup.required)
  describe("sorties vers un écran au banc Chrome", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

/** Dans la page : une source d'images (un flux et ses `VideoFrame` comptées) et des aides. */
const PAGE = `
(() => {
  const source = document.createElement("canvas");
  source.width = 320; source.height = 180;
  const paint = source.getContext("2d");
  const subscribers = new Set();
  const given = [];
  let n = 0;
  globalThis.bench = {
    source,
    given,
    feed: {
      width: 320, height: 180,
      subscribe(l) { subscribers.add(l); return () => subscribers.delete(l); },
    },
    subscribers,
    /** Une image neuve, d'un gris qui dit son rang, donnée à chaque abonné (chacun la sienne). */
    emit() {
      const v = (++n * 5) % 256;
      paint.fillStyle = "rgb(" + v + "," + v + "," + v + ")";
      paint.fillRect(0, 0, 320, 180);
      for (const l of subscribers) {
        const frame = new VideoFrame(source, { timestamp: n * 40000 });
        given.push(frame);
        l(frame, performance.now());
      }
      return v;
    },
    /** Un rafraîchissement de la fenêtre \`w\` (deux, pour que le premier dessin soit passé). */
    refreshed: (w) => new Promise((r) => w.requestAnimationFrame(() => w.requestAnimationFrame(r))),
    /** Les images données encore ouvertes (une image fermée n'a plus de format). */
    open: () => given.filter((f) => f.format !== null).length,
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    windowOf: (id) => window.open("", "nodefony-screen-" + id),
  };
  return true;
})()
`;

describe.skipIf(!runnable)(
  runnable
    ? "sorties vers un écran au banc Chrome (fenêtres, images et dessins comptés)"
    : `sorties vers un écran au banc Chrome — SAUTÉ : ${lookup.reason}`,
  () => {
    let chrome: IHeadlessChrome | null = null;
    let home: IBench | null = null;
    /** Les fenêtres de Chrome avant toute sortie (sa page vide, celle du banc). */
    let base = 0;
    const page = <T>(expression: string): Promise<T> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<T>(expression);
    };
    /** Les compteurs de Blink pour la page de la régie, après un ramasse-miettes. */
    const counted = async (): Promise<Record<string, number>> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      await chrome.cdp("HeapProfiler.collectGarbage");
      const { metrics } = (await chrome.cdp("Performance.getMetrics")) as {
        metrics: { name: string; value: number }[];
      };
      return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
    };
    /** Les fenêtres ouvertes dans ce Chrome. */
    const pages = async (): Promise<number> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      const { targetInfos } = (await chrome.cdp(
        "Target.getTargets",
        {},
        "browser",
      )) as { targetInfos: { type: string }[] };
      return targetInfos.filter((t) => t.type === "page").length;
    };

    beforeAll(async () => {
      chrome = await launchChrome(lookup.path ?? "", [
        // Deux écrans simulés (Chrome sans écran) : la régie, et une TV à sa droite.
        "--screen-info={0,0 1600x900 label=REGIE}{1600,0 1920x1080 label=TV}",
      ]);
      home = await serve(tmpdir());
      await openBenchPage(chrome, home.origin);
      // W3C Window Management §3.7 : la permission « window-management ».
      await chrome.cdp(
        "Browser.grantPermissions",
        { permissions: ["windowManagement"], origin: home.origin },
        "browser",
      );
      await chrome.cdp("Performance.enable");
      await chrome.evaluate(
        await bundleIife(entry("web/screens/index.ts"), "Screens"),
      );
      // Les images générées dans la page (la mire, l'amorce) : le morceau que `generatedFeed` charge.
      await chrome.evaluate(
        await bundleIife(entry("web/mixer/solo.ts"), "Generated"),
      );
      await chrome.evaluate(PAGE);
      base = await pages();
    }, LIFE.timeout);

    afterAll(async () => {
      await chrome?.close();
      await home?.close();
    });

    it(
      "lit les écrans (permission accordée) et ouvre une fenêtre par sortie",
      LIFE,
      async () => {
        const r = await page<{
          placement: boolean;
          fault: string | null;
          screens: number;
          current: number;
          placed: boolean;
          state: string;
          fullscreen: boolean;
          title: string;
        }>(`(async () => {
        const screens = globalThis.screens = await Screens.openScreens();
        const out = screens.output({ id: "antenne", label: "ANTENNE", screen: screens.list[0], image: null });
        const fullscreen = await out.fullscreen();
        const r = {
          placement: screens.placement, fault: screens.placementFault,
          screens: screens.list.length, current: screens.list.filter((s) => s.current).length,
          placed: out.placed, state: out.state, fullscreen,
          title: bench.windowOf("antenne").document.title,
        };
        out.close();
        return r;
      })()`);
        console.info(
          `écrans : placement ${String(r.placement)} (${r.fault ?? "accordé"}), ${r.screens} écran(s) ; plein écran demandé depuis la page de la régie : ${r.fullscreen ? "accordé" : "refusé"} (état « ${r.state} ») — Chrome sans écran, à constater sur deux écrans`,
        );
        expect(r).toMatchObject({
          placement: true,
          fault: null,
          current: 1,
          placed: true,
          title: "ANTENNE",
        });
        expect(r.screens).toBeGreaterThanOrEqual(1);
        expect(await pages()).toBe(base);
      },
    );

    it(
      "deux fenêtres dans le même geste : ce que Chrome en fait est écrit ; refusée, la seconde ne laisse rien",
      LIFE,
      async () => {
        const r = await page<{ second: string; outputs: number }>(`(() => {
        const one = screens.output({ id: "un", image: null });
        let second = "ouverte";
        try { screens.output({ id: "deux", image: null }).close(); } catch (e) { second = e.reason ?? String(e); }
        const outputs = screens.outputs.length;
        one.close();
        return { second, outputs };
      })()`);
        console.info(
          `deux fenêtres dans un geste : la seconde est « ${r.second} » (bloqueur de fenêtres de Chrome : une par geste, sauf site autorisé)`,
        );
        expect(["ouverte", "blocked"]).toContain(r.second);
        expect(r.outputs).toBe(1);
        expect(await pages()).toBe(base);
      },
    );

    it(
      "l'antenne : un dessin par image neuve, aucun sans image, chaque VideoFrame fermée, les points à l'écran",
      LIFE,
      async () => {
        const r = await page<{
          via: string;
          stats: { frames: number; draws: number; skipped: number };
          idle: number;
          open: number;
          shown: number;
          last: number;
          size: number[];
          burst: { frames: number; draws: number; skipped: number };
          openAfterBurst: number;
          subscribers: number;
        }>(`(async () => {
        const out = screens.output({ id: "a", image: { kind: "feed", feed: bench.feed } });
        const w = bench.windowOf("a");
        let last = 0;
        for (let i = 0; i < 50; i++) { last = bench.emit(); await bench.refreshed(w); }
        const stats = { ...out.stats };
        // Rien n'arrive pendant dix rafraîchissements : aucun dessin de plus.
        for (let i = 0; i < 10; i++) await bench.refreshed(w);
        const idle = out.stats.draws - stats.draws;
        const canvas = w.document.querySelector("canvas");
        const shown = canvas.getContext("2d").getImageData(160, 90, 1, 1).data[0];
        const open = bench.open();
        // Cinq images d'un coup, dans le même rafraîchissement : un seul dessin.
        const before = { ...out.stats };
        for (let i = 0; i < 5; i++) bench.emit();
        await bench.refreshed(w);
        const burst = { frames: out.stats.frames - before.frames, draws: out.stats.draws - before.draws, skipped: out.stats.skipped - before.skipped };
        // Une image en attente à la fermeture : fermée elle aussi.
        bench.emit();
        out.close();
        return { via: out.via ?? "fermée", stats, idle, open, shown, last, size: [canvas.width, canvas.height], burst, openAfterBurst: bench.open(), subscribers: bench.subscribers.size };
      })()`);
        console.info(
          `antenne : ${r.stats.frames} images, ${r.stats.draws} dessins, ${r.stats.skipped} sautées ; au repos ${r.idle} dessin ; rafale de 5 : ${r.burst.draws} dessin`,
        );
        // Tout ce qui arrive est dessiné ou sauté, jamais dessiné deux fois.
        expect(r.stats.frames).toBe(50);
        expect(r.stats.draws + r.stats.skipped).toBe(50);
        expect(r.stats.draws).toBeGreaterThan(0);
        expect(r.idle).toBe(0);
        expect(r.open).toBe(0);
        expect(r.size).toEqual([320, 180]);
        // Le gris de la dernière image est à l'écran (à l'arrondi de la conversion près).
        expect(Math.abs(r.shown - r.last)).toBeLessThanOrEqual(3);
        expect(r.burst).toEqual({ frames: 5, draws: 1, skipped: 4 });
        expect(r.openAfterBurst).toBe(0);
        expect(r.subscribers).toBe(0);
        expect(await pages()).toBe(base);
      },
    );

    it(
      "une tranche en piste : la <video> de la fenêtre la montre, la lib ne dessine rien",
      LIFE,
      async () => {
        const r = await page<{
          via: string | null;
          shown: number;
          width: number;
          draws: number;
          live: string;
        }>(`(async () => {
        const stream = bench.source.captureStream(25);
        const track = stream.getVideoTracks()[0];
        const out = screens.output({ id: "cam", image: { kind: "track", track } });
        const w = bench.windowOf("cam");
        const video = w.document.querySelector("video");
        let shown = 0;
        const count = () => { shown++; video.requestVideoFrameCallback(count); };
        video.requestVideoFrameCallback(count);
        // La source change d'image : la piste en donne une à chaque fois.
        for (let i = 0; i < 40 && shown < 5; i++) { bench.emit(); await bench.wait(50); }
        const r = { via: out.via, shown, width: video.videoWidth, draws: out.stats.draws };
        out.close();
        r.live = track.readyState;
        track.stop();
        return r;
      })()`);
        console.info(
          `piste : ${r.shown} images montrées par la <video> de la fenêtre, ${r.draws} dessin de la lib`,
        );
        expect(r.via).toBe("stream");
        expect(r.shown).toBeGreaterThanOrEqual(5);
        expect(r.width).toBe(320);
        expect(r.draws).toBe(0);
        // La piste appartient à sa tranche : la sortie fermée ne l'arrête pas.
        expect(r.live).toBe("live");
      },
    );

    it(
      "le multiview : UNE fenêtre, quatre cases ; les dessins de la lib ne dépendent pas du nombre de cases",
      LIFE,
      async () => {
        const before = await pages();
        const r = await page<{
          vias: (string | null)[];
          cells: number;
          columns: string;
          stats: { frames: number; draws: number; skipped: number };
          videos: number;
          tally: string[];
          sheets: number;
        }>(`(async () => {
        const tracks = [0, 1, 2].map(() => bench.source.captureStream(25).getVideoTracks()[0]);
        const view = globalThis.view = screens.multiview({ id: "mv", label: "MULTIVIEW", tiles: [
          { id: "antenne", label: "ANTENNE", image: { kind: "feed", feed: bench.feed } },
          ...tracks.map((track, i) => ({ id: "cam" + i, label: "CAM " + (i + 1), image: { kind: "track", track } })),
        ] });
        globalThis.tracks = tracks;
        const w = bench.windowOf("mv");
        for (let i = 0; i < 25; i++) { bench.emit(); await bench.refreshed(w); }
        view.tally("antenne", "program");
        view.tally("cam0", "preview");
        return {
          vias: view.tiles.map((id) => view.via(id)),
          cells: w.document.body.firstElementChild.children.length,
          columns: w.document.body.firstElementChild.style.gridTemplateColumns,
          stats: { ...view.stats },
          videos: w.document.querySelectorAll("video").length,
          // Le témoin : la classe, et la couleur que le moteur en calcule dans la fenêtre.
          tally: [...w.document.body.firstElementChild.children].map((c) => c.className + " " + w.getComputedStyle(c).outlineColor + " " + w.getComputedStyle(c).outlineStyle),
          sheets: w.document.adoptedStyleSheets.length,
        };
      })()`);
        expect(await pages()).toBe(before + 1);
        const closed = await page<{ open: number; live: string[] }>(`(() => {
        view.close();
        const live = tracks.map((t) => t.readyState);
        for (const t of tracks) t.stop();
        return { open: bench.open(), live };
      })()`);
        console.info(
          `multiview : 4 cases, 1 fenêtre, ${r.stats.frames} images d'antenne, ${r.stats.draws} dessins de la lib`,
        );
        expect(r.vias).toEqual(["canvas", "stream", "stream", "stream"]);
        expect([r.cells, r.videos]).toEqual([4, 3]);
        expect(r.columns).toBe("repeat(2, 1fr)");
        expect(r.tally.slice(0, 2)).toEqual([
          "nf-tally-program rgb(224, 32, 32) solid",
          "nf-tally-preview rgb(32, 176, 64) solid",
        ]);
        expect(r.tally[2]).toMatch(/^ .* none$/u);
        expect(r.sheets).toBe(1);
        expect(r.stats.frames).toBe(25);
        expect(r.stats.draws + r.stats.skipped).toBe(25);
        expect(closed).toEqual({ open: 0, live: ["live", "live", "live"] });
        expect(await pages()).toBe(before);
      },
    );

    it(
      "mémoire : 200 cycles ouvrir / fermer (antenne + piste + multiview) ne laissent ni fenêtre, ni document, ni écouteur, ni image",
      LIFE,
      async () => {
        // Chrome n'ouvre qu'UNE fenêtre par geste : une évaluation (un geste) par sortie.
        const cycle = async (n: number): Promise<number> => {
          await page<boolean>(
            "(globalThis.cam = bench.source.captureStream(25).getVideoTracks()[0], true)",
          );
          for (let i = 0; i < n; i++) {
            await page<boolean>(
              `(globalThis.a = screens.output({ id: "a", image: { kind: "feed", feed: bench.feed } }), true)`,
            );
            await page<boolean>(
              `(globalThis.b = screens.output({ id: "b", image: { kind: "track", track: cam } }), true)`,
            );
            await page<boolean>(`(async () => {
              const mv = screens.multiview({ id: "mv", tiles: [
                { id: "x", label: "X", image: { kind: "feed", feed: bench.feed } },
                { id: "y", label: "Y", image: { kind: "track", track: cam } },
              ] });
              bench.emit();
              await bench.refreshed(bench.windowOf("a"));
              // Une image en attente au retrait.
              bench.emit();
              a.close(); b.close(); mv.close();
              return true;
            })()`);
          }
          return page<number>(
            "(cam.stop(), bench.given.length = 0, globalThis.a = globalThis.b = null, screens.outputs.length)",
          );
        };
        // Un tour d'échauffement : ce que Chrome garde une fois pour toutes.
        expect(await cycle(5)).toBe(0);
        const before = await counted();
        const pagesBefore = await pages();
        expect(await cycle(200)).toBe(0);
        expect(await page<number>("bench.open()")).toBe(0);
        expect(await page<number>("bench.subscribers.size")).toBe(0);
        const after = await counted();
        console.info(
          `mémoire, 200 cycles (600 fenêtres) : documents ${before.Documents} → ${after.Documents}, écouteurs ${before.JSEventListeners} → ${after.JSEventListeners}, nœuds ${before.Nodes} → ${after.Nodes}, fenêtres ${pagesBefore} → ${await pages()}`,
        );
        expect(await pages()).toBe(pagesBefore);
        expect(after.Documents).toBeLessThanOrEqual(
          (before.Documents ?? 0) + 1,
        );
        expect(after.JSEventListeners).toBeLessThanOrEqual(
          before.JSEventListeners ?? 0,
        );
        expect(after.Nodes).toBeLessThanOrEqual((before.Nodes ?? 0) + 20);
      },
    );

    it(
      "la mire SEULE sur un écran (sans mélangeur) : UNE image faite, UN dessin, puis rien ; ses barres à l'écran ; tout fermé",
      LIFE,
      async () => {
        const r = await page<{
          via: string | null;
          stats: { frames: number; draws: number; skipped: number };
          idle: number;
          size: number[];
          white: number[];
          blue: number[];
          failed: boolean;
          second: number;
        }>(`(async () => {
        const feed = Generated.generatedFeed({ type: "bars", look: {} }, { width: 640, height: 360 });
        const out = screens.output({ id: "mire", image: { kind: "feed", feed } });
        const w = bench.windowOf("mire");
        // L'image est faite dans une promesse : attendue, puis dessinée.
        for (let i = 0; i < 50 && out.stats.draws === 0; i++) await bench.refreshed(w);
        const stats = { ...out.stats };
        for (let i = 0; i < 20; i++) await bench.refreshed(w);
        const idle = out.stats.draws - stats.draws + out.stats.frames - stats.frames;
        const canvas = w.document.querySelector("canvas");
        const g = canvas.getContext("2d");
        // SMPTE RP 219 : dans la bande haute, la 2e barre est blanche à 75 %, la dernière des sept est bleue.
        const at = (x) => [...g.getImageData(Math.round(640 * x), 60, 1, 1).data].slice(0, 3);
        const r = { via: out.via, stats, idle, size: [canvas.width, canvas.height], white: at(0.19), blue: at(0.82), failed: feed.failed };
        // Un second écran sur la même mire : sa copie de poignée, son dessin — aucune image refaite.
        let second = 0;
        const off = feed.subscribe((f) => { second++; f.close(); });
        off();
        r.second = second;
        out.close();
        feed.close();
        return r;
      })()`);
        console.info(
          `mire sur un écran : ${r.stats.frames} image, ${r.stats.draws} dessin ; vingt rafraîchissements de plus : ${r.idle} ; 75 % blanc ${r.white.join(",")}, bleu ${r.blue.join(",")}`,
        );
        expect(r.failed).toBe(false);
        expect(r.via).toBe("canvas");
        expect(r.stats).toEqual({ frames: 1, draws: 1, skipped: 0 });
        expect(r.idle).toBe(0);
        expect(r.size).toEqual([640, 360]);
        // Blanc 75 % : trois composantes égales, autour de 191 ; bleu : le bleu seul.
        expect(Math.max(...r.white) - Math.min(...r.white)).toBeLessThanOrEqual(
          4,
        );
        expect(r.white[0]).toBeGreaterThan(170);
        expect(r.white[0]).toBeLessThan(210);
        expect(r.blue[2]).toBeGreaterThan(150);
        expect(Math.max(r.blue[0] ?? 255, r.blue[1] ?? 255)).toBeLessThan(40);
        expect(r.second).toBe(1);
        expect(await pages()).toBe(base);
      },
    );

    it(
      "l'amorce SEULE sur un écran : « 3 », le flash, le noir — chaque image à son instant, jamais avant ; dessinée une fois ; fermée en route, rien ne reste",
      LIFE,
      async () => {
        const r = await page<{
          stats: { frames: number; draws: number; skipped: number };
          late: number[];
          luma: number[];
          after: number;
        }>(`(async () => {
        // Le temps de régie du banc : l'horloge de la page, en secondes.
        const now = () => performance.now() / 1000;
        // Lancée en retard : le 0 dans 3,5 s — « 10 » d'abord, « 3 » à 0,5 s, le flash à 1,5 s, le noir une image après.
        const zero = now() + 3.5;
        const feed = Generated.generatedFeed({ type: "countdown", zeroS: zero, zeroAtMs: NaN, fps: 25, ident: "BANC" }, { width: 640, height: 360, fps: 25, now });
        const out = screens.output({ id: "amorce", image: { kind: "feed", feed } });
        const w = bench.windowOf("amorce");
        // Un témoin : l'instant d'arrivée de chaque image, contre sa date ; et le centre de l'image (blanc au flash).
        const late = [];
        const luma = [];
        const probe = new OffscreenCanvas(8, 8).getContext("2d");
        const off = feed.subscribe((f, at) => {
          late.push(performance.now() - at);
          probe.drawImage(f, 0, 0, 8, 8);
          luma.push(probe.getImageData(0, 0, 1, 1).data[0]);
          f.close();
        });
        await bench.wait(2000);
        await bench.refreshed(w);
        const stats = { ...out.stats };
        off();
        out.close();
        feed.close();
        // Fermée : plus aucune image ne vient (un réveil laissé en donnerait).
        let after = 0;
        feed.subscribe((f) => { after++; f.close(); });
        await bench.wait(300);
        return { stats, late, luma, after };
      })()`);
        console.info(
          `amorce sur un écran : ${r.stats.frames} images, ${r.stats.draws} dessins, ${r.stats.skipped} sautées ; retard à l'arrivée (ms) : ${r.late.map((l) => l.toFixed(1)).join(" ")}`,
        );
        // « 10 », « 3 », le flash, le noir.
        expect(r.stats.frames).toBe(4);
        expect(r.stats.draws + r.stats.skipped).toBe(4);
        // Le coin de l'image : noir, noir, BLANC (le flash), noir.
        expect(
          r.luma.map((v) => (v > 200 ? "blanc" : v < 40 ? "noir" : "?")),
        ).toEqual(["noir", "noir", "blanc", "noir"]);
        // Jamais avant son instant (le minuteur ne réveille pas en avance, à 1 ms près).
        expect(Math.min(...r.late)).toBeGreaterThan(-1);
        expect(r.after).toBe(0);
        expect(await pages()).toBe(base);
      },
    );

    it(
      "la grille dans la PAGE (la future galerie de visio) : six pistes, six <video>, aucun dessin de la lib ; le témoin est une classe",
      LIFE,
      async () => {
        const r = await page<{
          vias: (string | null)[];
          videos: number;
          canvases: number;
          shown: number[];
          draws: number;
          columns: string;
          box: number[];
          tally: string[];
          sheets: number[];
          left: number;
          live: string[];
        }>(`(async () => {
        const host = document.createElement("div");
        host.style.cssText = "width:600px;height:400px";
        document.body.append(host);
        const tracks = [0, 1, 2, 3, 4, 5].map(() => bench.source.captureStream(25).getVideoTracks()[0]);
        const sheets = [document.adoptedStyleSheets.length];
        const grid = Screens.mountGrid(host, { tiles: tracks.map((track, i) => ({ id: "p" + i, label: "P" + i, image: { kind: "track", track } })) });
        sheets.push(document.adoptedStyleSheets.length);
        const videos = [...host.querySelectorAll("video")];
        const shown = videos.map(() => 0);
        videos.forEach((v, i) => { const count = () => { shown[i]++; v.requestVideoFrameCallback(count); }; v.requestVideoFrameCallback(count); });
        for (let i = 0; i < 60 && Math.min(...shown) < 3; i++) { bench.emit(); await bench.wait(50); }
        grid.tally("p1", "program");
        grid.tally("p2", "speaking");
        const cells = [...grid.el.children];
        const rect = cells[0].getBoundingClientRect();
        const r = {
          vias: grid.tiles.map((id) => grid.via(id)),
          videos: videos.length,
          canvases: host.querySelectorAll("canvas").length,
          shown,
          draws: grid.stats.draws + grid.stats.frames,
          columns: grid.el.style.gridTemplateColumns,
          box: [Math.round(rect.width), Math.round(rect.height)],
          tally: cells.slice(0, 3).map((c) => c.className + "|" + getComputedStyle(c).outlineColor),
        };
        grid.unmount();
        sheets.push(document.adoptedStyleSheets.length);
        r.sheets = sheets;
        r.left = host.childNodes.length;
        r.live = tracks.map((t) => t.readyState);
        for (const t of tracks) t.stop();
        host.remove();
        return r;
      })()`);
        console.info(
          `grille dans la page : 6 cases, images montrées par case ${r.shown.join(" ")}, ${r.draws} dessin ou image passés par la lib`,
        );
        expect(r.vias).toEqual(Array.from({ length: 6 }, () => "stream"));
        expect([r.videos, r.canvases]).toEqual([6, 0]);
        expect(Math.min(...r.shown)).toBeGreaterThanOrEqual(3);
        expect(r.draws).toBe(0);
        expect(r.columns).toBe("repeat(3, 1fr)");
        // 600 × 400, 3 colonnes et 2 rangées, 2 px entre les cases.
        expect(r.box).toEqual([199, 199]);
        expect(r.tally[0]).not.toContain("nf-tally");
        expect(r.tally[1]).toBe("nf-tally-program|rgb(224, 32, 32)");
        // Un nom libre : la classe est posée, sa règle est à l'application.
        expect(r.tally[2]).toMatch(/^nf-tally-speaking\|/u);
        expect(r.sheets).toEqual([0, 1, 0]);
        expect(r.left).toBe(0);
        expect(r.live).toEqual(Array.from({ length: 6 }, () => "live"));
      },
    );

    it(
      "mémoire : 200 cycles poser / retirer la grille dans la page ne laissent ni nœud, ni écouteur, ni image, ni feuille",
      LIFE,
      async () => {
        const cycle = (n: number): Promise<number> =>
          page<number>(`(async () => {
          const host = document.createElement("div");
          host.style.cssText = "width:400px;height:300px";
          document.body.append(host);
          const cam = bench.source.captureStream(25).getVideoTracks()[0];
          for (let i = 0; i < ${n}; i++) {
            const grid = Screens.mountGrid(host, { tiles: [
              { id: "x", label: "X", image: { kind: "feed", feed: bench.feed } },
              { id: "y", label: "Y", image: { kind: "track", track: cam } },
              { id: "z", label: "Z", image: null },
            ] });
            bench.emit();
            if (i % 20 === 0) await bench.refreshed(window);
            grid.tally("y", "program");
            grid.setTile({ id: "z", image: { kind: "track", track: cam } });
            // Une image en attente au retrait.
            bench.emit();
            grid.unmount();
          }
          cam.stop();
          host.remove();
          const open = bench.open();
          bench.given.length = 0;
          return open + bench.subscribers.size + document.adoptedStyleSheets.length;
        })()`);
        expect(await cycle(5)).toBe(0);
        const before = await counted();
        expect(await cycle(200)).toBe(0);
        const after = await counted();
        console.info(
          `grille dans la page, 200 cycles : nœuds ${before.Nodes} → ${after.Nodes}, écouteurs ${before.JSEventListeners} → ${after.JSEventListeners}, documents ${before.Documents} → ${after.Documents}`,
        );
        expect(after.Nodes).toBeLessThanOrEqual((before.Nodes ?? 0) + 20);
        expect(after.JSEventListeners).toBeLessThanOrEqual(
          before.JSEventListeners ?? 0,
        );
        expect(after.Documents).toBeLessThanOrEqual(before.Documents ?? 0);
      },
    );

    it("ferme le gestionnaire : plus aucune fenêtre", LIFE, async () => {
      expect(
        await page<number>("(screens.close(), screens.outputs.length)"),
      ).toBe(0);
      expect(await pages()).toBe(base);
    });

    it(
      "un clic dans la régie met la fenêtre de la TV en plein écran, sur la TV",
      LIFE,
      async () => {
        const opened = await page<string>(`(async () => {
          globalThis.screens = await Screens.openScreens();
          globalThis.tv = screens.output({ id: "tv", screen: screens.list.find((s) => s.label === "TV"), image: null });
          return tv.state;
        })()`);
        // Un autre geste : l'ouverture de la fenêtre a consommé le premier.
        const r = await page<{ ok: boolean; state: string; at: number[] }>(
          `(async () => {
            // Prise AVANT : la rechercher par window.open fait quitter le plein écran.
            const w = globalThis.tvWindow = bench.windowOf("tv");
            const ok = await tv.fullscreen();
            const state = tv.state;
            // La fenêtre prend la taille de l'écran un peu après l'accord.
            for (let i = 0; i < 50 && w.innerHeight !== 1080; i++) await bench.wait(20);
            return { ok, state, at: [w.screenX, w.innerWidth, w.innerHeight] };
          })()`,
        );
        expect(opened).toBe("open");
        expect(r).toEqual({
          ok: true,
          state: "fullscreen",
          at: [1600, 1920, 1080],
        });
        expect(await pages()).toBe(base + 1);
      },
    );

    it(
      "la TV en plein écran passe d'une image au multiview et revient, sans quitter le plein écran",
      LIFE,
      async () => {
        const r = await page<{
          mosaic: string[];
          during: [string, boolean, number];
          after: [string, boolean, number];
        }>(
          `(async () => {
            const w = globalThis.tvWindow;
            const seen = () => [tv.state, w.document.fullscreenElement !== null, w.document.querySelectorAll("[data-tile]").length];
            const m = tv.showMosaic({ tiles: [
              { id: "a", label: "ANTENNE", image: null },
              { id: "b", label: "Caméra", image: null },
            ] });
            const mosaic = [...m.tiles];
            await bench.wait(200);
            const during = seen();
            tv.setImage(null);
            await bench.wait(200);
            return { mosaic, during, after: seen() };
          })()`,
        );
        expect(r).toEqual({
          mosaic: ["a", "b"],
          during: ["fullscreen", true, 2],
          after: ["fullscreen", true, 1],
        });
        expect(await pages()).toBe(base + 1);
      },
    );

    // EN DERNIER : la page du banc est rechargée, tout ce qu'elle tenait est perdu.
    it(
      "la régie rechargée (F5) : la fenêtre en plein écran sur la TV se ferme avec elle",
      LIFE,
      async () => {
        await chrome?.cdp("Page.reload");
        await expect
          .poll(pages, { timeout: LIFE.timeout / 2, interval: 100 })
          .toBe(base);
      },
    );
  },
);
