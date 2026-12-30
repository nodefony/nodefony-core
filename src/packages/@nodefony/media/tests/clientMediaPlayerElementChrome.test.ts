/**
 * `<nodefony-player>` au banc Chrome (ADR `0035-media-lecteur-generique.md`, étape 3) :
 * « Fini quand une page HTML sans framework et une page React 19 l'utilisent
 * sans adaptateur ; navigation clavier et accessibilité vérifiées au banc
 * (axe-core). »
 *
 * Même décor que le banc du moteur (`playerBench.ts`) : médias ffmpeg, serveur
 * local, Chrome sans écran. La page reçoit un seul script : l'élément, React 19
 * et react-dom, empaquetés depuis un module virtuel (pas de JSX, donc pas de
 * `@types/react` à ajouter), puis axe-core tel qu'il est publié.
 *
 * Le clavier passe par des `KeyboardEvent` émis sur l'élément qui a le focus :
 * c'est ce que reçoit le code de l'élément. L'activation d'un bouton par OK
 * reste celle du navigateur, et n'est pas rejouée ici.
 */
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RolldownPlugin } from "rolldown";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import {
  bundleIife,
  generate,
  hasFfmpeg,
  openBenchPage,
  serve,
  type IBench,
} from "./playerBench";
import { LIFE_MS, RUN_MS, WAIT_MS } from "./patience";

// Ce banc ne juge AUCUNE durée (ses temps de première image sont affichés,
// pas tenus) : il juge des états, des événements, des pixels et l'audit
// axe-core. Ses délais ne sont donc que des bornes de vie (`patience.ts`),
// emboîtées : attente dans la page < évaluation < test. Avant, le délai par
// défaut de vitest (5 s) était PLUS COURT que les attentes du test (8 s) :
// sous charge il tombait le premier, sans dire ce qui était attendu.
vi.setConfig({ testTimeout: LIFE_MS });

const ELEMENT_ENTRY = fileURLToPath(
  new URL("../src/web/player/element/index.ts", import.meta.url),
);
const VIDEO_ENTRY = fileURLToPath(
  new URL("../src/web/video/index.ts", import.meta.url),
);
// Trouvé comme Node le trouve : d'ici comme du module où la lib déménage.
const AXE = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/**
 * Le module de la page : l'élément et React 19. Il est « posé » dans le dossier
 * des tests pour que `react` se résolve depuis `node_modules`, sans exister sur
 * le disque.
 */
const PAGE_MODULE = join(import.meta.dirname, "__element_page__.js");
const PAGE_SOURCE = `
export { defineNodefonyPlayer } from ${JSON.stringify(ELEMENT_ENTRY)};
export { deinterlace } from ${JSON.stringify(VIDEO_ENTRY)};
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
export { version as reactVersion } from "react";
/** Rend <nodefony-player {...props}> par React, tel qu'une application l'écrit. */
export function mountReact(container, props) {
  const root = createRoot(container);
  flushSync(() => root.render(createElement("nodefony-player", props)));
  return root;
}
`;
const virtualPage: RolldownPlugin = {
  name: "element-page",
  resolveId: (id) => (id === PAGE_MODULE ? PAGE_MODULE : null),
  load: (id) => (id === PAGE_MODULE ? PAGE_SOURCE : null),
};

/** Les outils de la page : trouver le focus, presser une touche, attendre un événement. */
const HARNESS = `
window.eb = {
  /** L'élément qui a le focus, à travers les Shadow DOM. */
  active() {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  },
  /** « screen » (l'élément), le part d'une commande, ou la balise. */
  focus(el) {
    const a = eb.active();
    if (a === el) return "screen";
    return a ? (a.getAttribute("part") || a.tagName.toLowerCase()) : "none";
  },
  /** Presse une touche là où est le focus ; vrai si l'élément l'a prise. */
  press(key) {
    const target = eb.active() || document.body;
    const e = new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true });
    return !target.dispatchEvent(e);
  },
  /** Attend un événement sur \`target\` (ou la condition \`ok\`), en ms. */
  wait(target, type, timeoutMs, ok) {
    return new Promise((resolve, reject) => {
      const t0 = performance.now();
      const timer = setTimeout(() => reject(new Error(type + " : rien en " + timeoutMs + " ms")), timeoutMs);
      const on = (e) => {
        if (ok && !ok(e)) return;
        clearTimeout(timer);
        target.removeEventListener(type, on);
        resolve(performance.now() - t0);
      };
      target.addEventListener(type, on);
    });
  },
  /** Attend que \`ok()\` soit vrai. */
  async until(ok, timeoutMs, what) {
    const end = performance.now() + timeoutMs;
    while (!ok()) {
      if (performance.now() > end) throw new Error(what + " : pas atteint en " + timeoutMs + " ms");
      await new Promise((r) => setTimeout(r, 50));
    }
  },
  /**
   * Ce que l'écran montre dans la boîte de \`el\` : une capture (PNG base64)
   * relue par un canvas. Rend la luminance moyenne (0-255) et son écart type —
   * noir : ~0 et ~0 ; la mire : élevés tous deux.
   */
  async shade(png, el) {
    const img = new Image();
    img.src = "data:image/png;base64," + png;
    await img.decode();
    const r = el.getBoundingClientRect();
    const k = img.naturalWidth / innerWidth;
    const w = Math.round(r.width * k), h = Math.round(r.height * k);
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.drawImage(img, r.left * k, r.top * k, w, h, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    let sum = 0, sq = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) {
      const y = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sum += y; sq += y * y; n++;
    }
    const mean = sum / n;
    return { mean: Math.round(mean), sd: Math.round(Math.sqrt(sq / n - mean * mean)) };
  },
  /** Audit axe-core de \`el\` (Shadow DOM compris) : les violations, en clair. */
  async axe(el) {
    const r = await axe.run(el, { resultTypes: ["violations"] });
    return r.violations.map((v) => v.id + " — " + v.help + " : " + v.nodes.map((n) => JSON.stringify(n.target)).join(", "));
  },
};
`;

const lookup = findChrome();
const runnable = lookup.path !== null && hasFfmpeg();
const why = lookup.path === null ? lookup.reason : "ffmpeg introuvable";

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  <nodefony-player> au banc Chrome : tests SAUTÉS, l'élément n'est PAS vérifié — ${why}.\n`,
  );

if (!runnable && lookup.required)
  describe("<nodefony-player> au banc Chrome", () => {
    it(`Chrome et ffmpeg sont exigés (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(why);
    });
  });

describe.skipIf(!runnable)(
  runnable
    ? "<nodefony-player> au banc Chrome (Chrome sans écran, hls.js réel)"
    : `<nodefony-player> au banc Chrome — SAUTÉ : ${why}`,
  () => {
    let chrome: IHeadlessChrome | null = null;
    let bench: IBench | null = null;
    let workdir = "";
    const measures: string[] = [];
    const measure = (line: string) => measures.push(line);

    const page = <T>(expression: string, timeoutMs?: number): Promise<T> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<T>(expression, timeoutMs);
    };
    /** Exécute un corps de fonction asynchrone dans la page (`el` : l'élément `#p`). */
    const run = <T>(body: string, timeoutMs = RUN_MS): Promise<T> =>
      page<T>(
        `(async () => { const el = document.getElementById("p"); ${body} })()`,
        timeoutMs,
      );
    const url = (path: string): string => `${bench?.origin ?? ""}${path}`;
    const VOD = (): string => url("/vod/master.m3u8");

    beforeAll(async () => {
      workdir = mkdtempSync(join(tmpdir(), "nodefony-element-"));
      generate(workdir, null);
      bench = await serve(workdir);
      const code = await bundleIife(PAGE_MODULE, "ElementBench", {
        plugins: [virtualPage],
        define: { "process.env.NODE_ENV": '"production"' },
      });
      chrome = await launchChrome(lookup.path ?? "", [
        "--autoplay-policy=no-user-gesture-required",
      ]);
      await openBenchPage(chrome, bench.origin);
      await page(code);
      await page(readFileSync(AXE, "utf8"));
      await page(HARNESS);
      await page(`ElementBench.defineNodefonyPlayer(); true`);
    }, LIFE_MS);

    beforeEach(async () => {
      if (chrome !== null) await page(`document.body.replaceChildren(); true`);
    });

    // Une panne armée par un test ne lui survit pas, même s'il échoue avant
    // de la lever : sinon les tests SUIVANTS attendent leurs segments derrière
    // elle et rougissent en cascade (vu sous charge le 22/12 : un test tombé,
    // puis cinq « firstframe : rien »).
    afterEach(() => {
      if (bench !== null) bench.fault = null;
    });

    afterAll(async () => {
      await chrome?.close();
      await bench?.close();
      if (workdir !== "") rmSync(workdir, { recursive: true, force: true });
      if (measures.length > 0)
        console.log(
          `\n<nodefony-player> au banc Chrome — mesures :\n  ${measures.join("\n  ")}\n`,
        );
    });

    it("page HTML sans framework : déclarée en balisage, l'élément lit, relaie les événements et tient le contrat HTMLVideoElement", async () => {
      const r = await run<{
        firstMs: number;
        bubbled: number;
        states: number;
        media: string[];
        paused: boolean;
        t: number;
        duration: number;
        width: number;
        phase: string;
        controlsShown: boolean;
        time: string;
        seekShown: boolean;
        liveShown: boolean;
        role: string | null;
        tabIndex: number;
        label: string | null;
      }>(`
        const got = { bubbled: 0, states: 0, media: new Set() };
        document.addEventListener("firstframe", () => got.bubbled++);
        document.addEventListener("statechange", () => got.states++);
        document.body.innerHTML = '<nodefony-player id="p" src=${JSON.stringify(VOD())} controls muted autoplay></nodefony-player>';
        const p = document.getElementById("p");
        for (const t of ["loadedmetadata", "playing", "timeupdate", "durationchange"])
          p.addEventListener(t, () => got.media.add(t));
        const firstMs = await eb.wait(p, "firstframe", ${WAIT_MS});
        await eb.until(() => p.currentTime > 0.5, ${WAIT_MS}, "la lecture avance");
        const sr = p.shadowRoot;
        return {
          firstMs, bubbled: got.bubbled, states: got.states, media: [...got.media].sort(),
          paused: p.paused, t: p.currentTime, duration: p.duration, width: p.videoWidth,
          phase: p.state.phase,
          controlsShown: !sr.querySelector('[part=controls]').hidden,
          time: sr.querySelector('[part=time]').textContent,
          seekShown: !sr.querySelector('[part=seek]').hidden,
          liveShown: !sr.querySelector('[part=live]').hidden,
          role: p.getAttribute("role"), tabIndex: p.tabIndex, label: p.getAttribute("aria-label"),
        };
      `);
      measure(`page HTML : première image ${r.firstMs.toFixed(0)} ms`);
      // Les événements du lecteur traversent la frontière du Shadow DOM.
      expect(r.bubbled).toBe(1);
      expect(r.states).toBeGreaterThan(0);
      // Les événements média, relayés sur l'élément.
      expect(r.media).toEqual([
        "durationchange",
        "loadedmetadata",
        "playing",
        "timeupdate",
      ]);
      expect(r.paused).toBe(false);
      expect(r.t).toBeGreaterThan(0.5);
      expect(r.duration).toBeGreaterThan(20);
      expect(r.width).toBeGreaterThan(0);
      expect(r.phase).toBe("playing");
      expect(r.controlsShown).toBe(true);
      expect(r.time).toMatch(/^\d+:\d\d \/ \d+:\d\d$/);
      expect(r.seekShown).toBe(true);
      expect(r.liveShown).toBe(false);
      expect(r.role).toBe("region");
      expect(r.tabIndex).toBe(0);
      expect(r.label).toBe("Lecteur vidéo");
    });

    it("balise au choix, posée avant la déclaration : l'élément se met à niveau ; la déclaration est idempotente", async () => {
      const r = await run<{
        before: boolean;
        after: boolean;
        same: boolean;
        first: boolean;
      }>(`
        document.body.innerHTML = '<late-player id="p" src=${JSON.stringify(VOD())} muted autoplay></late-player>';
        const p = document.getElementById("p");
        const before = "player" in p;
        const A = ElementBench.defineNodefonyPlayer("late-player");
        const B = ElementBench.defineNodefonyPlayer("late-player");
        await eb.wait(p, "firstframe", ${WAIT_MS});
        return { before, after: p instanceof A, same: A === B, first: p.state.firstFrameMs !== null };
      `);
      expect(r).toEqual({
        before: false,
        after: true,
        same: true,
        first: true,
      });
    });

    describe("la vidéo se vide (zap, reprise) : noir, ou la dernière image avec `keep-frame` (ADR D6)", () => {
      /** Ce que l'écran montre dans la boîte de l'élément (capture réelle). */
      const shot = async (): Promise<{ mean: number; sd: number }> => {
        if (chrome === null) throw new Error("Chrome n'est pas lancé");
        const png = await chrome.screenshot();
        return page(
          `eb.shade(${JSON.stringify(png)}, document.getElementById("p"))`,
        );
      };
      const pause = (ms: number) =>
        run(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
      // Mire `testsrc2` : lumineuse et contrastée ; noir : rien (l'attente
      // tourne au centre, d'où un écart type de quelques unités).
      const isPicture = (x: { mean: number; sd: number }) =>
        x.mean > 60 && x.sd > 30;
      const isBlack = (x: { mean: number; sd: number }) =>
        x.mean < 10 && x.sd < 20;
      /** Un élément qui lit la VOD ; `keep` : `keep-frame` ; `gpu` : le désentrelaceur. */
      const mount = (keep: boolean, gpu: boolean) =>
        run(`
          document.body.innerHTML = '<nodefony-player id="p" src=${JSON.stringify(VOD())} muted autoplay${keep ? " keep-frame" : ""} style="width:640px;height:360px"></nodefony-player>';
          const p = document.getElementById("p");
          if (${gpu}) p.canvasRenderer = (video, canvas) => ElementBench.deinterlace(video, canvas);
          await eb.wait(p, "firstframe", ${WAIT_MS});
          await new Promise((r) => setTimeout(r, 800));
          return true;
        `);
      /**
       * Segments sans réponse : un chargement lent, comme l'ouverture d'une
       * source. La panne dure jusqu'à ce que le test la lève (ou finisse),
       * pas « 60 s » : un test ralenti par la machine la verrait finir seule,
       * et jugerait « noir » une image revenue.
       */
      const hang = (on: boolean) => {
        if (bench !== null)
          bench.fault = on ? { kind: "hang", until: Infinity } : null;
      };
      /** Change la source ; rend la durée de l'appel dans la page (ms), copie comprise. */
      const zap = (src: string | null) =>
        run<number>(`
          const t0 = performance.now();
          if (${JSON.stringify(src)} === null) el.removeAttribute("src");
          else { el.src = ${JSON.stringify(src)}; el.load(); }
          return performance.now() - t0;
        `);

      for (const gpu of [false, true]) {
        const label = gpu ? "désentrelaceur" : "<video> seule";

        it(`sans keep-frame, ${label} : noir, comme une <video>`, async () => {
          await mount(false, gpu);
          expect(isPicture(await shot())).toBe(true);
          hang(true);
          await zap(`${VOD()}?b=1`);
          await pause(600);
          const changed = await shot();
          await zap(null);
          await pause(600);
          const removed = await shot();
          hang(false);
          expect(isBlack(changed), JSON.stringify(changed)).toBe(true);
          expect(isBlack(removed), JSON.stringify(removed)).toBe(true);
        });

        it(`keep-frame, ${label} : la dernière image reste — source changée, retirée, suivante en chargement — puis part à l'image suivante`, async () => {
          await mount(true, gpu);
          const playing = await shot();
          expect(isPicture(playing)).toBe(true);
          hang(true);
          const copyMs = await zap(`${VOD()}?b=1`);
          await pause(600);
          const changed = await shot();
          await zap(null);
          await pause(600);
          const removed = await shot();
          await zap(`${VOD()}?c=1`);
          await pause(600);
          const pending = await shot();
          const held = await run<{
            hidden: boolean;
            size: [number, number];
            kept: boolean;
          }>(
            `const s = el.shadowRoot.querySelector('[part="still"]'); return { hidden: s.hidden, size: [s.width, s.height], kept: el.hasAttribute("data-frame-kept") };`,
          );
          hang(false);
          await run(
            `await eb.wait(el, "firstframe", ${WAIT_MS}); return true;`,
          );
          const after = await run<{
            hidden: boolean;
            size: [number, number];
            kept: boolean;
          }>(
            `const s = el.shadowRoot.querySelector('[part="still"]'); return { hidden: s.hidden, size: [s.width, s.height], kept: el.hasAttribute("data-frame-kept") };`,
          );
          for (const x of [changed, removed, pending])
            expect(isPicture(x), JSON.stringify(x)).toBe(true);
          if (gpu) {
            // Le canvas du désentrelaceur tient l'image : aucune copie.
            expect(held).toEqual({ hidden: true, size: [0, 0], kept: true });
          } else {
            // Copie à la taille affichée (640 × 360, `devicePixelRatio` 1), pas codée.
            expect(held).toEqual({
              hidden: false,
              size: [640, 360],
              kept: true,
            });
          }
          expect(after).toEqual({ hidden: true, size: [0, 0], kept: false });
          measure(
            `keep-frame (${label}) : image gardée (luminance ${playing.mean} → ${changed.mean}, ${removed.mean}, ${pending.mean}) ; changement de source ${copyMs.toFixed(1)} ms dans la page, copie comprise`,
          );
        });
      }

      it("keep-frame : la source suivante échoue (erreur définitive) — noir sous le message", async () => {
        await mount(true, false);
        await run(
          `el.options = { retries: 0 }; await eb.wait(el, "firstframe", ${WAIT_MS}); return true;`,
        );
        await zap(url("/introuvable.m3u8"));
        await run(
          `await eb.until(() => el.state?.phase === "error", ${WAIT_MS}, "erreur"); await new Promise((r) => setTimeout(r, 300)); return true;`,
        );
        const failed = await shot();
        const still = await run<[boolean, boolean]>(
          `return [el.shadowRoot.querySelector('[part="still"]').hidden, el.hasAttribute("data-frame-kept")];`,
        );
        expect(still).toEqual([true, false]);
        // Le message d'erreur occupe le bas : la boîte reste sombre.
        expect(failed.mean, JSON.stringify(failed)).toBeLessThan(25);
      });
    });

    it("canvas à la taille codée (pixels non carrés) : affiché au format de la vidéo, centré, sans laisser voir la <video>", async () => {
      const r = await run<{
        host: [number, number];
        box: [number, number, number, number];
        pixels: [number, number];
        forced: [number, number];
      }>(`
        document.body.innerHTML = '<nodefony-player id="p" src=${JSON.stringify(VOD())} muted autoplay style="width:400px;aspect-ratio:4/3"></nodefony-player>';
        const p = document.getElementById("p");
        // Comme le désentrelaceur : le canvas aux dimensions CODÉES, ici 4:3
        // pour une vidéo 16:9 (640 × 360).
        p.canvasRenderer = (video, canvas) => {
          canvas.width = 480;
          canvas.height = 360;
          return { stop() {} };
        };
        await eb.wait(p, "firstframe", ${WAIT_MS});
        const c = p.canvas.getBoundingClientRect();
        const h = p.getBoundingClientRect();
        // L'application peut imposer le format (navigateur qui ignore les pixels non carrés).
        p.style.setProperty("--nodefony-player-aspect", "1.3333");
        const f = p.canvas.getBoundingClientRect();
        return {
          host: [h.width, h.height],
          box: [c.width, c.height, c.left - h.left, c.top - h.top],
          pixels: [p.canvas.width, p.canvas.height],
          forced: [f.width, f.height],
        };
      `);
      expect(r.pixels).toEqual([480, 360]);
      expect(r.host).toEqual([400, 300]);
      // 400 × 225 (16:9), centré verticalement dans 400 × 300.
      const [w, h, left, top] = r.box;
      expect(w).toBeCloseTo(400, 0);
      expect(h).toBeCloseTo(225, 0);
      expect(left).toBeCloseTo(0, 0);
      expect(top).toBeCloseTo(37.5, 0);
      expect(r.forced[0]).toBeCloseTo(400, 0);
      expect(r.forced[1]).toBeCloseTo(300, 0);
    });

    it("page React 19 sans adaptateur : propriétés riches posées, événements reçus par onxxx, démontage propre", async () => {
      const r = await run<{
        react: string;
        firstMs: number;
        states: number;
        retries: number | undefined;
        optionsAttr: string | null;
        controlsAttr: boolean;
        muted: boolean;
        playing: boolean;
        afterUnmount: {
          connected: boolean;
          player: boolean;
          statesAfter: number;
        };
      }>(`
        const box = document.createElement("div");
        document.body.append(box);
        const got = { first: 0, states: 0 };
        const t0 = performance.now();
        let firstMs = -1;
        const root = ElementBench.mountReact(box, {
          id: "p",
          src: ${JSON.stringify(VOD())},
          controls: true,
          muted: true,
          autoplay: true,
          options: { retries: 0 },
          onfirstframe: () => { got.first++; firstMs = performance.now() - t0; },
          onstatechange: () => { got.states++; },
        });
        const p = box.querySelector("nodefony-player");
        await eb.until(() => got.first > 0, ${WAIT_MS}, "première image par React");
        const seen = { retries: p.options.retries, optionsAttr: p.getAttribute("options"),
          controlsAttr: p.hasAttribute("controls"), muted: p.muted, playing: !p.paused };
        root.unmount();
        const statesAtUnmount = got.states;
        await new Promise((r) => setTimeout(r, 1500));
        return {
          react: ElementBench.reactVersion, firstMs, states: got.states, ...seen,
          afterUnmount: { connected: p.isConnected, player: p.player !== null, statesAfter: got.states - statesAtUnmount },
        };
      `);
      measure(
        `page React ${r.react} : première image ${r.firstMs.toFixed(0)} ms`,
      );
      expect(r.react).toMatch(/^19\./);
      expect(r.states).toBeGreaterThan(0);
      // Donnée riche : propriété, jamais attribut.
      expect(r.retries).toBe(0);
      expect(r.optionsAttr).toBeNull();
      // Scalaire : propriété reflétée en attribut.
      expect(r.controlsAttr).toBe(true);
      expect(r.muted).toBe(true);
      expect(r.playing).toBe(true);
      // Démonté : le moteur est détruit, plus aucun événement.
      expect(r.afterUnmount).toEqual({
        connected: false,
        player: false,
        statesAfter: 0,
      });
    });

    it("télécommande et clavier : OK, ±10 s, descente dans les commandes, parcours, muet, langue, plein écran", async () => {
      const r = await run<{
        screen: string;
        pausedByOk: boolean;
        resumedBySpace: boolean;
        forward: number;
        back: number;
        path: string[];
        mute: boolean[];
        lang: [string, string];
        audioMs: number;
        fullscreen: [boolean, boolean];
        escapeOutside: boolean;
        unknown: boolean;
      }>(`
        document.body.innerHTML = '<nodefony-player id="p" src=${JSON.stringify(VOD())} controls muted autoplay></nodefony-player>';
        const p = document.getElementById("p");
        await eb.wait(p, "firstframe", ${WAIT_MS});
        await eb.until(() => p.state.audioTracks.length === 2, ${WAIT_MS}, "deux pistes son");
        p.focus();
        const screen = eb.focus(p);
        // OK met en pause, Espace relance.
        eb.press("Enter");
        const pausedByOk = p.paused;
        eb.press(" ");
        await eb.until(() => !p.paused, ${WAIT_MS}, "relance par Espace");
        const resumedBySpace = !p.paused;
        // ±10 s.
        const t0 = p.currentTime;
        eb.press("ArrowRight");
        await eb.wait(p, "seeked", ${WAIT_MS});
        const forward = p.currentTime - t0;
        const t1 = p.currentTime;
        eb.press("ArrowLeft");
        await eb.wait(p, "seeked", ${WAIT_MS});
        const back = p.currentTime - t1;
        // Bas descend dans les commandes, gauche et droite y circulent, haut remonte.
        const path = [];
        for (const key of ["ArrowDown", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft", "ArrowUp"]) {
          eb.press(key);
          path.push(eb.focus(p));
        }
        // Muet.
        const mute = [p.muted];
        eb.press("m"); mute.push(p.muted);
        eb.press("m"); mute.push(p.muted);
        // Langue suivante.
        const langOf = () => p.state.audioTracks.find((t) => t.id === p.state.audioTrack)?.lang ?? "";
        const before = langOf();
        const a0 = performance.now();
        eb.press("a");
        await eb.until(() => langOf() !== before && !p.paused && p.state.phase === "playing", ${WAIT_MS}, "langue suivante");
        const audioMs = performance.now() - a0;
        const lang = [before, langOf()];
        // Plein écran, puis Retour.
        eb.press("f");
        await eb.until(() => document.fullscreenElement === p, ${WAIT_MS}, "plein écran");
        const inFs = document.fullscreenElement === p;
        p.focus();
        eb.press("Escape");
        await eb.until(() => document.fullscreenElement === null, ${WAIT_MS}, "sortie du plein écran");
        const fullscreen = [inFs, document.fullscreenElement === p];
        // Hors plein écran, Retour est laissé à l'application ; une touche inconnue aussi.
        const escapeOutside = eb.press("Escape");
        const unknown = eb.press("x");
        return { screen, pausedByOk, resumedBySpace, forward, back, path, mute, lang, audioMs, fullscreen, escapeOutside, unknown };
      `);
      measure(
        `touche « a » → langue suivante, lecture reprise : ${r.audioMs.toFixed(0)} ms`,
      );
      expect(r.screen).toBe("screen");
      expect(r.pausedByOk).toBe(true);
      expect(r.resumedBySpace).toBe(true);
      expect(r.forward).toBeGreaterThan(8.5);
      expect(r.forward).toBeLessThan(11.5);
      expect(r.back).toBeLessThan(-8.5);
      expect(r.back).toBeGreaterThan(-11.5);
      // « live » est caché en VOD : le parcours le saute, et boucle.
      expect(r.path).toEqual([
        "play",
        "mute",
        "rate",
        "audio",
        "pip",
        "fullscreen",
        "play",
        "fullscreen",
        "screen",
      ]);
      expect(r.mute).toEqual([true, false, true]);
      expect(r.lang).toEqual(["fr", "en"]);
      expect(r.fullscreen).toEqual([true, false]);
      expect(r.escapeOutside).toBe(false);
      expect(r.unknown).toBe(false);
    });

    it("plein écran sans l'API (iPhone) ou refusé : l'élément remplit la fenêtre, même dans un ancêtre transformé, et Retour en sort", async () => {
      const r = await run<{
        filled: boolean[];
        label: string[];
        events: number;
        size: boolean;
        left: boolean;
      }>(`
        document.body.innerHTML = '<div style="transform:translateX(40px);width:300px"><nodefony-player id="p" src=${JSON.stringify(VOD())} controls muted></nodefony-player></div>';
        const p = document.getElementById("p");
        const button = p.shadowRoot.querySelector("[part=fullscreen]");
        let events = 0;
        document.addEventListener("fullscreenchange", () => events++);
        const filled = [], label = [];
        Object.defineProperty(document, "fullscreenEnabled", { value: false, configurable: true });
        await p.toggleFullscreen();
        const box = p.getBoundingClientRect();
        const size = box.left === 0 && box.top === 0 && Math.abs(box.width - innerWidth) < 20 && Math.abs(box.height - innerHeight) < 20;
        filled.push(p.fullscreen); label.push(button.getAttribute("aria-label"));
        p.focus(); eb.press("Escape");
        filled.push(p.fullscreen); label.push(button.getAttribute("aria-label"));
        delete document.fullscreenEnabled;
        p.requestFullscreen = () => Promise.reject(new TypeError("refus"));
        await p.toggleFullscreen();
        filled.push(p.fullscreen);
        await p.toggleFullscreen();
        filled.push(p.fullscreen);
        return { filled, label, events, size, left: p.hasAttribute("popover") || p.hasAttribute("data-fill") };
      `);
      expect(r.filled).toEqual([true, false, true, false]);
      expect(r.label).toEqual(["Quitter le plein écran", "Plein écran"]);
      expect(r.events).toBe(4);
      expect(r.size).toBe(true);
      expect(r.left).toBe(false);
    });

    it("plein écran de repli : le reste de la page est inerte, Échap sort où que soit le focus, la page revient où elle était", async () => {
      const r = await run<{
        inert: boolean[];
        full: boolean[];
        scroll: [number, number];
        removed: number;
      }>(`
        document.body.innerHTML = '<button id="b">page</button><div style="height:900px"></div><section><p id="s">voisin</p><nodefony-player id="p" src=${JSON.stringify(VOD())} controls muted></nodefony-player></section><div style="height:3000px"></div>';
        const p = document.getElementById("p"), b = document.getElementById("b"), s = document.getElementById("s");
        Object.defineProperty(document, "fullscreenEnabled", { value: false, configurable: true });
        scrollTo(0, 700);
        const y0 = scrollY;
        await p.toggleFullscreen();
        const inert = [b.inert && s.inert && !p.inert];
        const full = [p.fullscreen];
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        full.push(p.fullscreen);
        inert.push(b.inert || s.inert);
        await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
        const y1 = scrollY;
        // Retirée de la page en plein écran : la page l'apprend, et redevient utilisable.
        await p.toggleFullscreen();
        let removed = 0;
        document.addEventListener("fullscreenchange", () => removed++, { once: true });
        p.remove();
        inert.push(b.inert || s.inert);
        delete document.fullscreenEnabled;
        return { inert, full, scroll: [y0, y1], removed };
      `);
      expect(r.inert).toEqual([true, false, false]);
      expect(r.full).toEqual([true, false]);
      expect(r.scroll).toEqual([700, 700]);
      expect(r.removed).toBe(1);
    });

    it("au doigt : le premier toucher ramène les commandes sans rien actionner, le suivant les cache, deux touchers avancent", async () => {
      const r = await run<{
        blind: [boolean, boolean, boolean];
        hidden: boolean;
        muted: boolean;
        forward: number;
      }>(`
        document.body.innerHTML = '<nodefony-player id="p" style="width:600px" src=${JSON.stringify(VOD())} controls muted autoplay></nodefony-player>';
        const p = document.getElementById("p"), sr = p.shadowRoot;
        await eb.wait(p, "firstframe", ${WAIT_MS});
        const video = sr.querySelector("video"), mute = sr.querySelector("[part=mute]");
        const tap = (el, x = 0.5) => {
          const b = p.getBoundingClientRect();
          const at = { bubbles: true, composed: true, cancelable: true, clientX: b.left + b.width * x, clientY: b.top + 5 };
          el.dispatchEvent(new PointerEvent("pointerdown", { ...at, pointerType: "touch" }));
          el.dispatchEvent(new MouseEvent("click", at));
        };
        const rest = () => new Promise((ok) => setTimeout(ok, 400));
        p.setAttribute("data-idle", "");
        const gone = getComputedStyle(sr.querySelector("[part=controls]")).opacity !== undefined;
        tap(video);
        const blind = [gone, p.hasAttribute("data-idle"), p.paused];
        await rest();
        tap(video);
        const hidden = p.hasAttribute("data-idle") && !p.paused;
        tap(mute); // invisible : rien
        const muted = p.muted;
        await rest();
        const t0 = p.currentTime;
        tap(video, 0.9); tap(video, 0.9);
        await eb.wait(p, "seeked", ${WAIT_MS});
        return { blind, hidden, muted, forward: p.currentTime - t0 };
      `);
      expect(r.blind).toEqual([true, false, false]);
      expect(r.hidden).toBe(true);
      expect(r.muted).toBe(true);
      expect(r.forward).toBeGreaterThan(8.5);
    });

    it("tourner le téléphone : plein écran si la vidéo joue, retour en le remettant droit ; `no-rotate` le coupe", async () => {
      const r = await run<boolean[]>(`
        document.body.innerHTML = '<nodefony-player id="p" src=${JSON.stringify(VOD())} controls muted></nodefony-player>';
        const real = window.matchMedia;
        let type = "portrait-primary";
        const define = (o, k, get) => Object.defineProperty(o, k, { get, configurable: true });
        window.matchMedia = (q) => (q.includes("coarse") ? { matches: true } : real.call(window, q));
        define(screen, "width", () => 390); define(screen, "height", () => 844);
        define(screen.orientation, "type", () => type);
        define(document, "fullscreenEnabled", () => false);
        const turn = (to) => { type = to; screen.orientation.dispatchEvent(new Event("change")); return p.fullscreen; };
        const p = document.getElementById("p");
        await eb.until(() => p.state !== null, ${WAIT_MS}, "le lecteur");
        const seen = [turn("landscape-primary")]; // en pause : rien
        turn("portrait-primary");
        await p.play();
        seen.push(turn("landscape-primary"), turn("portrait-primary"));
        p.setAttribute("no-rotate", "");
        seen.push(turn("landscape-primary"));
        window.matchMedia = real;
        delete screen.width; delete screen.height; delete screen.orientation.type; delete document.fullscreenEnabled;
        return seen;
      `);
      expect(r).toEqual([false, true, false, false]);
    });

    it("déplacé dans la page, la lecture continue ; étroit, rien ne déborde ; les textes suivent la langue de la page", async () => {
      const r = await run<{
        same: boolean;
        t: [number, number];
        overflow: number[];
        play: string | null;
        custom: (string | null)[];
      }>(`
        document.body.innerHTML = '<div id="a"><nodefony-player id="p" src=${JSON.stringify(VOD())} controls muted autoplay></nodefony-player></div><div id="b" lang="en-GB"></div>';
        const p = document.getElementById("p"), sr = p.shadowRoot;
        await eb.wait(p, "firstframe", ${WAIT_MS});
        await eb.until(() => p.currentTime > 0.5, ${WAIT_MS}, "la lecture avance");
        const before = p.player, t0 = p.currentTime;
        document.getElementById("b").append(p);
        await new Promise((ok) => setTimeout(ok, 100));
        const same = p.player === before, t1 = p.currentTime;
        const play = sr.querySelector("[part=play]").getAttribute("aria-label");
        p.labels = { pause: "Halt" };
        const custom = ["play", "mute"].map((n) => sr.querySelector("[part=" + n + "]").getAttribute("aria-label"));
        const overflow = [];
        for (const w of [900, 480, 320, 280, 160]) {
          p.style.width = w + "px";
          const right = p.getBoundingClientRect().right;
          overflow.push(Math.max(0, ...[...sr.querySelectorAll("[part=controls] > *")].map((c) => Math.round(c.getBoundingClientRect().right - right))));
        }
        return { same, t: [t0, t1], overflow, play, custom };
      `);
      expect(r.same).toBe(true);
      expect(r.t[1]).toBeGreaterThanOrEqual(r.t[0]);
      expect(r.play).toBe("Pause");
      expect(r.custom).toEqual(["Halt", "Unmute"]);
      expect(r.overflow).toEqual([0, 0, 0, 0, 0]);
    });

    it("direct : « Direct » affiché, pas de barre de position, gauche et droite laissées à l'application", async () => {
      const r = await run<{
        time: string;
        seekShown: boolean;
        liveShown: boolean;
        arrows: boolean[];
        liveLabel: string | null;
      }>(`
        document.body.innerHTML = '<nodefony-player id="p" src=${JSON.stringify(url("/live/master.m3u8"))} live controls muted autoplay></nodefony-player>';
        const p = document.getElementById("p");
        await eb.wait(p, "firstframe", ${WAIT_MS});
        p.focus();
        const sr = p.shadowRoot;
        return {
          time: sr.querySelector('[part=time]').textContent,
          seekShown: !sr.querySelector('[part=seek]').hidden,
          liveShown: !sr.querySelector('[part=live]').hidden,
          liveLabel: sr.querySelector('[part=live]').getAttribute("aria-label"),
          arrows: [eb.press("ArrowLeft"), eb.press("ArrowRight")],
        };
      `);
      expect(r).toEqual({
        time: "Direct",
        seekShown: false,
        liveShown: true,
        liveLabel: "Revenir au direct",
        arrows: [false, false],
      });
    });

    it("boutons de l'application DANS la barre (`start`, `end`) : flèches de l'un à l'autre, plein écran tenu par l'application, barre laissée à l'application (`no-idle`)", async () => {
      const got = await run<{
        order: string[];
        toggled: number;
        full: string | null;
        idle: boolean;
      }>(`
        document.body.innerHTML = '<nodefony-player id="p" controls no-idle src=${JSON.stringify(VOD())} muted style="width:1200px"><button slot="start" aria-label="A">A</button><div slot="end" style="display:contents"><button aria-label="B">B</button><button role="menuitemradio">non</button><button disabled>non</button></div></nodefony-player>';
        const p = document.getElementById("p");
        const sr = p.shadowRoot;
        await eb.wait(p, "firstframe", ${WAIT_MS});
        const deep = () => (document.activeElement === p ? sr.activeElement : document.activeElement);
        const press = (key) => deep().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true }));
        sr.querySelector("[part=play]").focus();
        const order = [];
        for (let i = 0; i < 20; i++) {
          order.push(deep().getAttribute("part") ?? deep().getAttribute("aria-label"));
          press("ArrowRight");
          if (deep() === sr.querySelector("[part=play]")) break;
        }
        let toggled = 0;
        p.fullscreenHost = { active: false, toggle: () => { toggled++; } };
        sr.querySelector("[part=fullscreen]").click();
        p.fullscreenHost = { active: true, toggle: () => { toggled++; } };
        const full = sr.querySelector("[part=fullscreen]").getAttribute("aria-label");
        press("f");
        await p.play();
        p.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 3400));
        const out = { order, toggled, full, idle: p.hasAttribute("data-idle") };
        p.remove();
        return out;`);
      expect(got.order.slice(0, 2)).toEqual(["play", "A"]);
      expect(got.order).toContain("B");
      expect(got.order).not.toContain(null);
      expect(got.order.at(-1)).toBe("fullscreen");
      expect(got).toMatchObject({
        toggled: 2,
        full: "Quitter le plein écran",
        idle: false,
      });
    });

    it("commandes de l'application dans le slot : la barre de secours disparaît, bas y conduit le focus ; la lecture ne les efface pas tant qu'elles ont le focus", async () => {
      const r = await run<{
        assigned: number;
        fallbackRendered: boolean;
        focus: string;
        taken: boolean;
        idleWithFocus: boolean;
        idleOnScreen: boolean;
      }>(`
        document.body.innerHTML = '<nodefony-player id="p" src=${JSON.stringify(VOD())} muted><div slot="controls"><button id="mine">À moi</button></div></nodefony-player>';
        const p = document.getElementById("p");
        await eb.wait(p, "loadedmetadata", ${WAIT_MS});
        const sr = p.shadowRoot;
        p.focus();
        const taken = eb.press("ArrowDown");
        const focus = document.activeElement.id;
        // Lecture, focus sur la commande de l'application : la barre reste
        // (à la télécommande, un focus effacé serait invisible).
        await p.play();
        document.getElementById("mine").focus();
        await new Promise((ok) => setTimeout(ok, 3400));
        const idleWithFocus = p.hasAttribute("data-idle");
        // Focus rendu à l'écran : elle s'efface, comme toujours.
        p.focus();
        await new Promise((ok) => setTimeout(ok, 3400));
        const idleOnScreen = p.hasAttribute("data-idle");
        return {
          assigned: sr.querySelector("slot[name=controls]").assignedElements().length,
          fallbackRendered: sr.querySelector("[part=controls]").getClientRects().length > 0,
          focus,
          taken,
          idleWithFocus,
          idleOnScreen,
        };
      `);
      expect(r).toEqual({
        assigned: 1,
        fallbackRendered: false,
        focus: "mine",
        taken: true,
        idleWithFocus: false,
        idleOnScreen: true,
      });
    });

    it("sans commandes : une surface, comme une <video> sans controls — ni focus, ni clavier, ni clic ; `load()` ne crée qu'un lecteur", async () => {
      const r = await run<{
        tabindex: string | null;
        shortcuts: string | null;
        keyTaken: boolean;
        pausedAfterClick: boolean;
        sameAfterLoad: boolean;
        withControls: string | null;
      }>(`
        const p = document.createElement("nodefony-player");
        p.id = "p";
        p.muted = true;
        p.autoplay = true;
        document.body.append(p);
        p.src = ${JSON.stringify(VOD())};
        p.load();
        const first = p.player;
        await new Promise((r) => setTimeout(r, 0));
        const sameAfterLoad = first !== null && p.player === first;
        await eb.wait(p, "firstframe", ${WAIT_MS});
        p.video.click();
        const pausedAfterClick = p.paused;
        p.video.focus();
        const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });
        const keyTaken = !p.dispatchEvent(e);
        const out = { tabindex: p.getAttribute("tabindex"), shortcuts: p.getAttribute("aria-keyshortcuts"), keyTaken, pausedAfterClick, sameAfterLoad };
        p.controls = true;
        return { ...out, withControls: p.getAttribute("tabindex") };
      `);
      expect(r).toEqual({
        tabindex: null,
        shortcuts: null,
        keyTaken: false,
        pausedAfterClick: false,
        sameAfterLoad: true,
        withControls: "0",
      });
    });

    it("axe-core : aucune violation, en lecture avec commandes", async () => {
      const violations = await run<string[]>(`
        document.body.innerHTML = '<main><h1>Banc</h1><nodefony-player id="p" src=${JSON.stringify(VOD())} controls muted autoplay></nodefony-player></main>';
        const p = document.getElementById("p");
        await eb.wait(p, "firstframe", ${WAIT_MS});
        await eb.until(() => !p.shadowRoot.querySelector("[part=audio]").hidden, ${WAIT_MS}, "bouton de langue");
        return eb.axe(p);
      `);
      expect(violations).toEqual([]);
    });

    it("erreur définitive : `error` sans bulle, code stable, message annoncé (role=alert), « Réessayer » ; axe-core sans violation", async () => {
      const r = await run<{
        reason: string;
        bubbled: number;
        messageShown: boolean;
        message: string;
        role: string | null;
        spinnerShown: boolean;
        retry: string;
        relabelled: string;
        violations: string[];
      }>(`
        document.body.innerHTML = "<main><h1>Banc</h1></main>";
        let bubbled = 0;
        document.addEventListener("error", () => bubbled++);
        const p = document.createElement("nodefony-player");
        p.id = "p";
        p.options = { retries: 0 };
        p.controls = true;
        p.src = ${JSON.stringify(url("/absent/master.m3u8"))};
        let reason = "";
        p.addEventListener("error", (e) => { reason = e.detail.reason; });
        document.querySelector("main").append(p);
        await eb.until(() => reason !== "", ${WAIT_MS}, "erreur définitive");
        const sr = p.shadowRoot;
        const msg = sr.querySelector("[part=message]");
        const out = {
          reason, bubbled,
          messageShown: !msg.hidden,
          message: msg.querySelector("p").textContent,
          role: msg.getAttribute("role"),
          spinnerShown: !sr.querySelector("[part=spinner]").hidden,
          retry: sr.querySelector("[part=retry]").textContent,
          violations: await eb.axe(p),
        };
        p.labels = { retry: "Retry" };
        out.relabelled = sr.querySelector("[part=retry]").textContent;
        return out;
      `);
      expect(r).toEqual({
        reason: "network",
        bubbled: 0,
        messageShown: true,
        message: "Le flux est injoignable.",
        role: "alert",
        spinnerShown: false,
        retry: "Réessayer",
        relabelled: "Retry",
        violations: [],
      });
    });
  },
);
