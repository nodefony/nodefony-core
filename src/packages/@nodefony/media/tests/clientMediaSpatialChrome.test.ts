/**
 * `media/web/spatial` au banc Chrome (ADR `0034-media-contrat.md`, D14 ; D5) : un
 * glissé de souris RAPIDE — une place à chaque quantum de rendu (128
 * échantillons, 2,9 ms) — dans un vrai `AudioContext` qui tourne.
 *
 * Le bug d'origine (Chrome 158, macOS, fenêtre Placement, casque) :
 * `NotSupportedError: setValueCurveAtTime(…, 91.3705…, 0.05) overlaps
 * setValueCurveAtTime(…, 91.3676…, 0.05)` sur `pointermove` — la place de ce
 * mouvement n'était pas appliquée. Cause : Chromium repousse la valeur tenue
 * de `cancelAndHoldAtTime` à l'instant de son fil audio
 * (`ClampNewEventsToCurrentTime`), DANS la courbe suivante ; voir le
 * commentaire de `glide()` dans `Spatializer.ts`. Le contexte `playback`
 * (rendu par rafales) rend la course quasi certaine. Mesuré avec l'ancien
 * chemin (2026-12-12) : au casque en `playback`, 115 places refusées sur
 * 332 ; en balance, 96 sauts hors quantum figé (pire 0,033) en `playback`,
 * 16 (pire 0,013) en `interactive` — trois tests sur quatre tombent.
 *
 * Ce qui se prouve ici, en `playback` puis en `interactive` :
 * - aucune exception, sur des centaines de places à un quantum d'écart ;
 * - la DERNIÈRE place est atteinte (les `PannerNode` HRTF regardent
 *   l'azimut demandé ∓ 30°, demi-largeur d'une stéréo) ;
 * - en balance stéréo, la sortie d'une source constante (les gains du
 *   panoramique, eux-mêmes) n'a aucun saut (D5) : tout écart d'un
 *   échantillon au suivant au-delà de 10⁻³ (hors des jonctions des tampons
 *   de la capture, un `ScriptProcessorNode`, qui peut en perdre un) doit
 *   être un QUANTUM FIGÉ — 128 échantillons égaux, puis la reprise, au plus
 *   le mouvement d'un quantum et demi. C'est le verrou de Chromium : le fil
 *   audio qui ne l'obtient pas (la page est en train d'écrire le paramètre)
 *   remplit le quantum de la valeur précédente
 *   (`AudioParamHandler::ValuesForFrameRange`, `AutoTryLock`). Tout chemin
 *   qui écrit pendant le rendu y est exposé ; mesuré : 5 à 10 en 3 s en
 *   `playback`, aucun en `interactive`. Les sauts de l'ancien chemin n'ont
 *   pas cette forme (courbe figée jusqu'à sa fin, ou repartie d'ailleurs) ;
 * - le coût d'une place (`place()`, en µs), affiché.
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
import { bundleIife, openBenchPage, serve, type IBench } from "./playerBench";

const SPATIAL_ENTRY = fileURLToPath(
  new URL("../src/web/spatial/index.ts", import.meta.url),
);

/** Durée du glissé, en ms : 120 ms de mouvement, 120 ms de repos, en boucle. */
const DRAG_MS = 3000;
/** Taille des tampons de la capture. */
const CAPTURE = 4096;

interface IDragResult {
  /** Places appliquées. */
  calls: number;
  /** Places refusées par le moteur, et la première erreur. */
  errors: number;
  first: string | null;
  /** Azimut de la dernière place, en degrés. */
  last: number;
  /** Ce que regardent les `PannerNode` (casque), en degrés ; vide en balance. */
  heard: number[];
  /** La balance finale (`StereoPannerNode.pan`) ; `null` au casque. */
  pan: number | null;
  /** Coût moyen d'une place, en µs. */
  us: number;
  /** Sauts au-delà de 10⁻³ (balance) qui sont un quantum figé, puis les autres. */
  frozen: number;
  jumps: number;
  /** Le plus grand des autres. */
  worst: number;
}

const lookup = findChrome();
const runnable = lookup.path !== null;

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  spatialisation au banc Chrome : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );

if (!runnable && lookup.required)
  describe("spatialisation au banc Chrome", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

describe.skipIf(!runnable)(
  runnable
    ? "spatialisation au banc Chrome (AudioContext qui tourne)"
    : `spatialisation au banc Chrome — SAUTÉ : ${lookup.reason}`,
  () => {
    let chrome: IHeadlessChrome | null = null;
    let home: IBench | null = null;
    const measures: string[] = [];

    beforeAll(async () => {
      chrome = await launchChrome(lookup.path ?? "", [
        "--autoplay-policy=no-user-gesture-required",
      ]);
      // Une page de 127.0.0.1 (contexte sécurisé) : le relevé du son est un
      // worklet, qu'`about:blank` n'a pas.
      home = await serve(tmpdir());
      await openBenchPage(chrome, home.origin);
      await chrome.evaluate(await bundleIife(SPATIAL_ENTRY, "Spatial"));
    }, 60_000);

    afterAll(async () => {
      await chrome?.close();
      await home?.close();
      if (measures.length > 0)
        console.log(
          `\nspatialisation au banc Chrome — mesures :\n  ${measures.join("\n  ")}\n`,
        );
    });

    /**
     * Un glissé : une place à chaque nouvel instant de `currentTime`, 2° par
     * place, aller-retour entre −150° et +150°.
     */
    const drag = (
      latencyHint: AudioContextLatencyCategory,
      mode: "hrtf" | "stereo",
    ): Promise<IDragResult> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<IDragResult>(
        `(async () => {
          const ctx = new AudioContext({ sampleRate: 44100, latencyHint: ${JSON.stringify(latencyHint)} });
          await ctx.resume();
          const panners = [];
          const createPanner = ctx.createPanner.bind(ctx);
          ctx.createPanner = () => { const p = createPanner(); panners.push(p); return p; };
          let balance = null;
          const createStereoPanner = ctx.createStereoPanner.bind(ctx);
          ctx.createStereoPanner = () => (balance = createStereoPanner());
          const hrtf = ${JSON.stringify(mode)} === "hrtf";
          const s = Spatial.createSpatializer(ctx, "voice", { mode: ${JSON.stringify(mode)} },
            hrtf ? { channels: 2 } : {});
          const src = new ConstantSourceNode(ctx, { offset: 1 });
          src.connect(s.input);
          // Le relevé du son, SUR LE FIL AUDIO (un worklet) : un
          // ScriptProcessor, sur le fil principal, perd des morceaux quand la
          // page est étouffée (charge 40, mesuré le 12/12 : des « sauts » de
          // 0,097 qui n'étaient que des trous du relevé). Chaque morceau dit
          // sa trame : un trou du relevé se voit, et n'est pas compté.
          const recorder = \`registerProcessor("bench-rec", class extends AudioWorkletProcessor {
            constructor() { super(); this.buf = new Float32Array(${CAPTURE}); this.fill = 0; this.at = 0; }
            process(inputs) {
              const x = inputs[0]?.[0];
              if (x === undefined) return true;
              if (this.fill === 0) this.at = currentFrame;
              this.buf.set(x, this.fill);
              this.fill += x.length;
              if (this.fill === ${CAPTURE}) {
                this.port.postMessage({ at: this.at, data: this.buf }, [this.buf.buffer]);
                this.buf = new Float32Array(${CAPTURE});
                this.fill = 0;
              }
              return true;
            }
          });\`;
          await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([recorder], { type: "text/javascript" })));
          const rec = [];
          let recording = true;
          const capture = new AudioWorkletNode(ctx, "bench-rec", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
          capture.port.onmessage = (e) => { if (recording) rec.push(e.data); };
          s.output.connect(capture).connect(ctx.destination);
          src.start();
          const channel = new MessageChannel();
          const tick = () => new Promise((r) => { channel.port1.onmessage = r; channel.port2.postMessage(0); });
          let calls = 0, errors = 0, first = null, seen = -1, az = 0, dir = 1, cost = 0;
          const t0 = performance.now();
          // Le temps du glissement, et au moins 120 places : une machine chargée
          // rend ses quantums par paquets (77 places en ${DRAG_MS} ms à la
          // charge 40, mesuré le 12/12) — le compte ne doit pas dépendre d'elle.
          const going = () => {
            const ms = performance.now() - t0;
            return ms < ${DRAG_MS} || (calls < 120 && ms < ${4 * DRAG_MS});
          };
          while (going()) {
            await tick();
            const now = ctx.currentTime;
            if (now === seen) continue;
            seen = now;
            if (Math.floor((performance.now() - t0) / 120) % 2 === 1) continue;
            az += 2 * dir;
            if (Math.abs(az) >= 150) dir = -dir;
            try {
              const t = performance.now();
              s.place({ azimuth: az });
              cost += performance.now() - t;
              calls++;
            }
            catch (e) { errors++; first ??= String(e).slice(0, 240); }
          }
          // Deux glissements au plus, et de la marge.
          await new Promise((r) => setTimeout(r, 400));
          recording = false;
          const heard = panners.map((p) =>
            Math.atan2(p.positionX.value, -p.positionZ.value) * 180 / Math.PI);
          const pan = balance === null ? null : balance.pan.value;
          await ctx.close();
          const y = new Float32Array(rec.length * ${CAPTURE});
          rec.forEach((b, j) => y.set(b.data, j * ${CAPTURE}));
          // Un morceau qui ne suit pas le précédent : la jonction n'est pas comparée.
          const joins = new Set(rec.flatMap((b, j) =>
            j > 0 && b.at !== rec[j - 1].at + ${CAPTURE} ? [j * ${CAPTURE}] : []));
          let frozen = 0, jumps = 0, worst = 0;
          for (let i = 129; i + 2 < y.length; i++) {
            if (joins.has(i)) continue;
            const d = Math.abs(y[i] - y[i - 1]);
            if (d <= 1e-3) continue;
            let still = true;
            for (let k = i - 128; still && k < i - 1; k++) still = y[k] === y[k + 1];
            if (still && d <= 1.5 * 128 * Math.abs(y[i + 2] - y[i + 1]) + 1e-4) frozen++;
            else { jumps++; worst = Math.max(worst, d); }
          }
          return { calls, errors, first, last: az, heard, pan,
            us: Math.round((cost / Math.max(1, calls)) * 1000), frozen, jumps, worst };
        })()`,
        4 * DRAG_MS + 20_000,
      );
    };

    for (const hint of ["playback", "interactive"] as const) {
      it(`casque (HRTF, stéréo) en « ${hint} » : une place par quantum, aucune exception, la dernière atteinte`, async () => {
        const r = await drag(hint, "hrtf");
        measures.push(
          `casque, ${hint} : ${r.calls} places, ${r.us} µs chacune, ${r.errors} refusées`,
        );
        expect(r.first).toBeNull();
        expect(r.errors).toBe(0);
        expect(r.calls).toBeGreaterThan(100);
        expect(r.heard).toHaveLength(2);
        const [left = NaN, right = NaN] = r.heard;
        expect(Math.abs(left - (r.last - 30))).toBeLessThan(0.5);
        expect(Math.abs(right - (r.last + 30))).toBeLessThan(0.5);
      }, 40_000);

      it(`balance stéréo en « ${hint} » : une place par quantum, aucune exception, la dernière atteinte, aucun saut (D5)`, async () => {
        const r = await drag(hint, "stereo");
        measures.push(
          `balance, ${hint} : ${r.calls} places, ${r.us} µs chacune, ${r.errors} refusées, ${r.frozen} quantums figés (verrou), ${r.jumps} autres sauts (pire ${r.worst.toFixed(4)})`,
        );
        expect(r.first).toBeNull();
        expect(r.errors).toBe(0);
        expect(r.calls).toBeGreaterThan(100);
        expect(
          Math.abs((r.pan ?? NaN) - Math.sin((r.last * Math.PI) / 180)),
        ).toBeLessThan(1e-3);
        // Le défaut cherché (une place appliquée SANS rampe) saute à presque
        // chaque place, de 0,015 à 0,02 sur le canal gauche (gain à puissance
        // constante, 2° par place). Une machine chargée fait au plus un
        // quantum rendu en retard ici et là : mesuré (charge 20, 12/12) 1
        // saut de 0,0024 (−52 dB) pour 133 places — pas un clic, un faux
        // rouge si l'on exigeait zéro. Puis (charge de la suite complète,
        // 12/12) 1 saut de 0,0247 pour 167 places : un seul saut peut valoir
        // celui du défaut — c'est leur NOMBRE qui les sépare (le défaut : 92
        // sur 159, vérifié en retirant la rampe). D'où : 1 place sur 50 au
        // plus ; et aucun saut d'un vrai clic (deux places sans rampe : 0,04).
        expect(r.jumps).toBeLessThanOrEqual(Math.floor(r.calls / 50));
        expect(r.worst).toBeLessThan(0.05);
      }, 40_000);
    }
  },
);
