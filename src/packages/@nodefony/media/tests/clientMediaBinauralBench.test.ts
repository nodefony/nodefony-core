/**
 * Banc du rendu binaural (ADR D22, étape 1) : l'ambisonie d'ordre 3 et son
 * décodeur fixe MagLS, calculé depuis SADIE II v2-2 (tête KU100, Apache 2.0),
 * face au `PannerNode` HRTF du moteur et à la HRIR mesurée.
 *
 * Données (non versionnées, 117 Mo) : Zenodo 12092466, `D1.zip`, décompressé
 * dans `~/.cache/nodefony-media/sadie-ii-v2-2` (ou `NODEFONY_SADIE_DIR`) :
 *   unzip D1.zip "D1/D1_HRIR_WAV/48K_24bit/*" "D1/D1_HRIR_WAV/44K_16bit/*"
 *
 *   BINAURAL_BENCH=1 npx vitest run frontend/src/tests/clientMediaBinauralBench.test.ts
 *   BINAURAL_LISTEN=1 … : écrit aussi les fichiers d'écoute (macOS : `say`)
 *     dans ~/.cache/nodefony-media/ecoute-binaural/
 *   BINAURAL_WRITE=1 … : régénère `web/spatial/ku100.ts` (D22, étape 2)
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { OfflineAudioContext } from "node-web-audio-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildGraph,
  clickRatio,
  decodedHrir,
  designDecoder,
  diffuseError,
  directionError,
  GRAPH_JS,
  itdOf,
  nearest,
  readSadie,
  readWav,
  sadieDir,
  sine,
  sweep,
  THIRDS,
  thirdOctaves,
  WORKLET_JS,
  writeWav,
  type IBenchSource,
  type IBenchSpec,
  type IDecoder,
  type IHrirSet,
} from "./binaural";
import {
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { openBenchPage, serve } from "./playerBench";
import { binauralFiltersAt } from "../src/web/spatial/Binaural";
import type { IBinauralFilters } from "../src/model/spatial";

const ON = process.env["BINAURAL_BENCH"] === "1";
const LISTEN = process.env["BINAURAL_LISTEN"] === "1";
const SADIE = ON ? sadieDir() : null;
const CHROME = findChrome().path;
const SR = 48000;
/** Les enceintes principales du 7.1 de la lib (D14, `model/spatial.ts`). */
const SPEAKERS = [
  ["L", -30],
  ["R", 30],
  ["C", 0],
  ["BL", -135],
  ["BR", 135],
  ["SL", -90],
  ["SR", 90],
] as const;
const FROM = Math.round(0.1 * SR);
const log = (s: string): void => console.log(`[binaural] ${s}`);

async function renderNode(
  spec: IBenchSpec,
  seconds: number,
): Promise<Float32Array[]> {
  const ctx = new OfflineAudioContext(2, Math.round(seconds * SR), SR);
  buildGraph(ctx as unknown as BaseAudioContext, spec);
  const b = await ctx.startRendering();
  return [b.getChannelData(0), b.getChannelData(1)];
}

/** Le glisser d'une voix (−90° → +90° par 2° toutes les 10 ms) et la scène 7.1 tournée de 360° en 2 s. */
const dragScene = (): IBenchSource[] => [
  { samples: sine(440, -20, 1.3, SR), path: sweep(-90, 90, 0.2, 1.1) },
];
const rotateScene = (): IBenchSource[] =>
  SPEAKERS.map(([, a], i) => ({
    samples: sine(440, -26, 2.6, SR, i),
    path: sweep(a, a + 360, 0.3, 2.3),
  }));

describe.skipIf(SADIE === null)(
  "binaural — le décodeur d'ordre 3 (D22, étape 1)",
  () => {
    let set: IHrirSet;
    let full: IDecoder;
    let sym: IDecoder;
    beforeAll(() => {
      set = readSadie(SADIE ?? "", SR);
      full = designDecoder(set, { order: 3, cutoff: 2000, symmetric: false });
      sym = designDecoder(set, { order: 3, cutoff: 2000, symmetric: true });
    }, 60_000);

    it("SADIE : l'écart gauche/droite — la tête ou la chaîne de mesure ? (D22, décision 15)", () => {
      // La KU100 est symétrique : l'oreille gauche à (az, el) doit valoir l'oreille droite à
      // (−az, el). Un écart CONSTANT (toutes directions, toutes fréquences) vient de la chaîne
      // (micros, préamplis) ; un écart qui dépend de la direction vient de la tête ou de sa pose.
      const n = set.az.length;
      const key = (az: number, el: number): string =>
        `${(((Math.round(az * 100) / 100) % 360) + 360) % 360}|${Math.round(el * 100) / 100}`;
      const index = new Map<string, number>();
      for (let q = 0; q < n; q++)
        index.set(key(set.az[q] ?? 0, set.el[q] ?? 0), q);
      const lt = set.left.map((h) => thirdOctaves(h, set.rate));
      const rt = set.right.map((h) => thirdOctaves(h, set.rate));
      const k = THIRDS.length;
      const low = THIRDS.map((f, i) => (f >= 120 && f <= 2100 ? i : -1)).filter(
        (i) => i >= 0,
      );
      const diffs: { q: number; d: Float64Array }[] = [];
      for (let q = 0; q < n; q++) {
        const m = index.get(key(360 - (set.az[q] ?? 0), set.el[q] ?? 0));
        if (m === undefined) continue;
        const a = lt[q] as Float64Array;
        const b = rt[m] as Float64Array;
        diffs.push({
          q,
          d: Float64Array.from(
            { length: k },
            (_, i) => (a[i] ?? 0) - (b[i] ?? 0),
          ),
        });
      }
      log(`symétrie : ${diffs.length} directions sur ${n} ont leur miroir`);
      expect(diffs.length).toBeGreaterThan(0.9 * n);
      const pct = (xs: number[], p: number): number => {
        const s = xs.toSorted((x, y) => x - y);
        return (
          s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? Number.NaN
        );
      };
      const f2 = (x: number): string => (x >= 0 ? "+" : "") + x.toFixed(2);
      // Par tiers d'octave : moyenne pondérée sur la sphère, médiane, p10 / p90.
      for (let i = 0; i < k; i++) {
        let sw = 0;
        let s = 0;
        const xs: number[] = [];
        for (const { q, d } of diffs) {
          const w = set.weight[q] ?? 0;
          sw += w;
          s += w * (d[i] ?? 0);
          xs.push(d[i] ?? 0);
        }
        log(
          `  ${Math.round(THIRDS[i] ?? 0)} Hz : G − D(miroir) moy ${f2(s / sw)} méd ${f2(pct(xs, 0.5))} p10 ${f2(pct(xs, 0.1))} p90 ${f2(pct(xs, 0.9))} dB`,
        );
      }
      // Bande 125 Hz – 2 kHz, par direction : sa répartition, et selon l'azimut et la hauteur.
      const band = diffs.map(({ q, d }) => ({
        q,
        v: low.reduce((acc, i) => acc + (d[i] ?? 0), 0) / low.length,
      }));
      const vs = band.map((b) => b.v);
      log(
        `125 Hz–2 kHz par direction : méd ${f2(pct(vs, 0.5))} p5 ${f2(pct(vs, 0.05))} p25 ${f2(pct(vs, 0.25))} p75 ${f2(pct(vs, 0.75))} p95 ${f2(pct(vs, 0.95))} dB`,
      );
      for (const [lo, hi, label] of [
        [-90, -30, "hauteur −90…−30°"],
        [-30, 30, "hauteur −30…+30°"],
        [30, 91, "hauteur +30…+90°"],
      ] as const) {
        const sel = band
          .filter(({ q }) => (set.el[q] ?? 0) >= lo && (set.el[q] ?? 0) < hi)
          .map((b) => b.v);
        log(`  ${label} : méd ${f2(pct(sel, 0.5))} (${sel.length} directions)`);
      }
      for (const az of [0, 30, 60, 90, 120, 150, 180]) {
        const q = index.get(key(az, 0));
        const b = band.find((x) => x.q === q);
        log(
          `  plan horizontal, az ${az}° (et son miroir) : ${b === undefined ? "—" : f2(b.v)} dB`,
        );
      }
      // Champ diffus : énergie moyenne de chaque oreille sur la sphère.
      const diffuse = (t: Float64Array[]): Float64Array =>
        Float64Array.from({ length: k }, (_, i) => {
          let sw = 0;
          let s = 0;
          t.forEach((x, q) => {
            const w = set.weight[q] ?? 0;
            sw += w;
            s += w * 10 ** ((x[i] ?? 0) / 10);
          });
          return 10 * Math.log10(s / sw);
        });
      const dl = diffuse(lt);
      const dr = diffuse(rt);
      log(
        `champ diffus G − D : ${Array.from(dl, (x, i) => f2(x - (dr[i] ?? 0))).join(" ")} dB (tiers 100 Hz–16 kHz)`,
      );
      // Le même écart au jeu 44,1 kHz (même tête, autre conversion) ?
      const s44 = readSadie(SADIE ?? "", 44100);
      const q0 = nearest(s44, 0, 0);
      const a44 = thirdOctaves(s44.left[q0] ?? new Float32Array(0), 44100);
      const b44 = thirdOctaves(s44.right[q0] ?? new Float32Array(0), 44100);
      log(
        `44,1 kHz, de face, 125 Hz–2 kHz : G − D ${f2(low.reduce((acc, i) => acc + (a44[i] ?? 0) - (b44[i] ?? 0), 0) / low.length)} dB`,
      );
      // Une tête tournée de δ sur le plateau décale le « zéro » de l'ILD ET de l'ITD de δ :
      // l'azimut où chacun s'annule, autour de la face, sur l'anneau horizontal.
      const ring = Array.from({ length: n }, (_, q) => q)
        .filter((q) => Math.abs(set.el[q] ?? 1) < 0.01)
        .map((q) => {
          const a = set.az[q] ?? 0;
          return { q, az: a > 180 ? a - 360 : a };
        })
        .filter(({ az }) => Math.abs(az) <= 10)
        .toSorted((x, y) => x.az - y.az);
      const ild = (q: number): number => {
        const a = lt[q] as Float64Array;
        const b = rt[q] as Float64Array;
        return (
          low.reduce((acc, i) => acc + (a[i] ?? 0) - (b[i] ?? 0), 0) /
          low.length
        );
      };
      const itd = (q: number): number =>
        itdOf(
          set.left[q] ?? new Float32Array(0),
          set.right[q] ?? new Float32Array(0),
          set.rate,
        );
      const zero = (f: (q: number) => number): number => {
        for (let j = 1; j < ring.length; j++) {
          const p = ring[j - 1];
          const c = ring[j];
          if (p === undefined || c === undefined) continue;
          const fp = f(p.q);
          const fc = f(c.q);
          if (fp === 0) return p.az;
          if (Math.sign(fp) !== Math.sign(fc))
            return p.az + ((c.az - p.az) * fp) / (fp - fc);
        }
        return Number.NaN;
      };
      log(
        `anneau horizontal ±10° (${ring.length} points, pas ${ring.length > 1 ? ((ring.at(-1)?.az ?? 0) - (ring[0]?.az ?? 0)) / (ring.length - 1) : 0}°) : ITD à 0° ${itd(index.get(key(0, 0)) ?? 0).toFixed(1)} µs ; zéro de l'ILD 125 Hz–2 kHz à ${zero(ild).toFixed(2)}°, zéro de l'ITD à ${zero(itd).toFixed(2)}° (azimut AmbiX, positif à gauche)`,
      );
    }, 300_000);

    it("MagLS d'ordre 3 face à la HRIR mesurée : timbre en champ diffus, retard interaural, écart par direction", () => {
      const ls = designDecoder(set, {
        order: 3,
        cutoff: null,
        symmetric: true,
      });
      const dLs = diffuseError(set, ls);
      log(
        `moindres carrés seuls : champ diffus ${dLs.at(-1)?.toFixed(1)} dB à 16 kHz (la perte d'aigu que MagLS corrige)`,
      );
      expect(dLs.at(-1) ?? 0).toBeLessThan(-10);
      for (const [name, dec] of [
        ["complet", full],
        ["symétrique", sym],
      ] as const) {
        expect(dec.truncation).toBeLessThan(0.005);
        const df = diffuseError(set, dec);
        log(
          `${name} : champ diffus ${Array.from(df, (x) => x.toFixed(1)).join(" ")} dB (tiers 100 Hz–16 kHz)`,
        );
        for (const x of df) expect(Math.abs(x)).toBeLessThanOrEqual(1);
        for (const [label, az] of [...SPEAKERS, ["dessus 30°", 0] as const]) {
          const el = label === "dessus 30°" ? 30 : 0;
          const e = directionError(set, dec, az, el);
          const stat = (a: Float64Array): string => {
            let mx = 0;
            let mean = 0;
            for (const x of a) {
              mx = Math.max(mx, Math.abs(x));
              mean += Math.abs(x) / a.length;
            }
            return `moy ${mean.toFixed(1)} max ${mx.toFixed(1)}`;
          };
          log(
            `  ${name} ${label} (${az}°, ${el}°) : G ${stat(e.left)} D ${stat(e.right)} dB ; ITD ${e.itdMeasured.toFixed(0)} → ${e.itdDecoded.toFixed(0)} µs`,
          );
          expect(Math.abs(e.itdDecoded - e.itdMeasured)).toBeLessThan(40);
        }
      }
      // De face (le dialogue, D21) : l'écart moyen reste sous 1,5 dB par oreille.
      for (const dec of [full, sym]) {
        const e = directionError(set, dec, 0);
        for (const ear of [e.left, e.right]) {
          let mean = 0;
          for (const x of ear) mean += Math.abs(x) / ear.length;
          expect(mean).toBeLessThan(1.5);
        }
      }
      expect(THIRDS.length).toBe(23);
    }, 120_000);

    it("Node : le graphe rend le calcul ; aucun clic en glissant une voix ni en tournant une scène (D5) ; latence nulle", async () => {
      for (const [dec, layout] of [
        [full, "full"],
        [sym, "full"],
        [sym, "sym"],
      ] as const) {
        const base = {
          render: "C",
          order: 3,
          layout,
          left: dec.left,
          right: dec.right,
        } as const;
        const imp = new Float32Array(SR / 10);
        imp[0] = 1;
        const [l = imp, r = imp] = await renderNode(
          { ...base, sources: [{ samples: imp, path: [[0, 30, 0]] }] },
          0.05,
        );
        const [dl, dr] = decodedHrir(dec, 30);
        let diff = 0;
        let peak = 0;
        for (let i = 0; i < dl.length; i++) {
          diff = Math.max(
            diff,
            Math.abs((l[i] ?? 0) - (dl[i] ?? 0)),
            Math.abs((r[i] ?? 0) - (dr[i] ?? 0)),
          );
          peak = Math.max(peak, Math.abs(dl[i] ?? 0), Math.abs(dr[i] ?? 0));
        }
        expect(diff / peak).toBeLessThan(1e-5);
        const drag = await renderNode({ ...base, sources: dragScene() }, 1.3);
        const turn = await renderNode({ ...base, sources: rotateScene() }, 2.6);
        const ratios = [...drag, ...turn].map((x) =>
          clickRatio(x, FROM, 440, SR),
        );
        log(
          `Node ${dec.symmetric ? "symétrique" : "complet"}/${layout} : graphe − calcul ${(diff / peak).toExponential(1)} ; dérivée seconde × ${ratios.map((x) => x.toFixed(3)).join(" ")}`,
        );
        for (const x of ratios) expect(x).toBeLessThanOrEqual(1.44);
      }
    });

    describe.skipIf(CHROME === null)("Chrome", () => {
      let chrome: IHeadlessChrome;
      let home: Awaited<ReturnType<typeof serve>>;
      let dir: string;
      let files = 0;
      beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), "binaural-"));
        chrome = await launchChrome(CHROME ?? "", []);
        home = await serve(dir);
        await openBenchPage(chrome, home.origin);
        await chrome.evaluate(`(() => {
        window.build = ${GRAPH_JS};
        window.workletUrl = URL.createObjectURL(new Blob([${JSON.stringify(WORKLET_JS)}], { type: "text/javascript" }));
        window.fromWire = async (v) => {
          if (Array.isArray(v)) return Promise.all(v.map(window.fromWire));
          if (v !== null && typeof v === "object") {
            if (typeof v.f32 === "string") return new Float32Array(await (await fetch(v.f32)).arrayBuffer());
            const o = {};
            for (const [k, x] of Object.entries(v)) o[k] = await window.fromWire(x);
            return o;
          }
          return v;
        };
        window.b64 = (f) => {
          const u = new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
          let s = "";
          for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
          return btoa(s);
        };
        window.offline = async (spec, seconds) => {
          const ctx = new OfflineAudioContext(2, Math.round(seconds * 48000), 48000);
          if (spec.encoder === "worklet") await ctx.audioWorklet.addModule(window.workletUrl);
          window.build(ctx, spec);
          return ctx;
        };
        return true;
      })()`);
      }, 60_000);
      afterAll(async () => {
        await chrome?.close();
        await home?.close();
        rmSync(dir, { recursive: true, force: true });
      });

      /** Les `Float32Array` partent en fichiers servis, le reste en JSON. */
      const wire = (v: unknown): unknown => {
        if (v instanceof Float32Array) {
          const name = `/${files++}.f32`;
          writeFileSync(
            join(dir, name),
            new Uint8Array(v.buffer, v.byteOffset, v.byteLength),
          );
          return { f32: name };
        }
        if (Array.isArray(v)) return v.map(wire);
        if (v !== null && typeof v === "object")
          return Object.fromEntries(
            Object.entries(v).map(([k, x]) => [k, wire(x)]),
          );
        return v;
      };
      async function renderChrome(
        spec: IBenchSpec,
        seconds: number,
      ): Promise<Float32Array[]> {
        const out = await chrome.evaluate<string[]>(
          `(async () => {
          const spec = await window.fromWire(${JSON.stringify(wire(spec))});
          const ctx = await window.offline(spec, ${seconds});
          const b = await ctx.startRendering();
          return [window.b64(b.getChannelData(0)), window.b64(b.getChannelData(1))];
        })()`,
          300_000,
        );
        return out.map((s) => {
          const u = Uint8Array.from(Buffer.from(s, "base64"));
          return new Float32Array(u.buffer);
        });
      }
      /** % d'un cœur : temps de rendu hors ligne / durée du son, le meilleur de 3. */
      async function costChrome(
        spec: IBenchSpec,
        seconds: number,
      ): Promise<number> {
        return chrome.evaluate<number>(
          `(async () => {
          const spec = await window.fromWire(${JSON.stringify(wire(spec))});
          let best = Infinity;
          for (let k = 0; k < 3; k++) {
            const ctx = await window.offline(spec, ${seconds});
            const t0 = performance.now();
            await ctx.startRendering();
            best = Math.min(best, performance.now() - t0);
          }
          return best / (${seconds} * 10);
        })()`,
          600_000,
        );
      }

      it("Chrome : C sans clic, même sortie que Node ; A claque ; latence et attaque", async () => {
        for (const [dec, layout] of [
          [full, "full"],
          [sym, "sym"],
        ] as const) {
          const base = {
            render: "C",
            order: 3,
            layout,
            left: dec.left,
            right: dec.right,
          } as const;
          for (const [name, scene, seconds] of [
            ["glisser", dragScene(), 1.3],
            ["scène", rotateScene(), 2.6],
          ] as const) {
            const c = await renderChrome({ ...base, sources: scene }, seconds);
            const n = await renderNode({ ...base, sources: scene }, seconds);
            let diff = 0;
            let peak = 0;
            c.forEach((x, ch) => {
              for (let i = 0; i < x.length; i++) {
                diff = Math.max(
                  diff,
                  Math.abs((x[i] ?? 0) - (n[ch]?.[i] ?? 0)),
                );
                peak = Math.max(peak, Math.abs(x[i] ?? 0));
              }
            });
            const ratios = c.map((x) => clickRatio(x, FROM, 440, SR));
            log(
              `Chrome C ${layout} ${name} : dérivée seconde × ${ratios.map((x) => x.toFixed(3)).join(" ")} ; Chrome − Node ${(diff / peak).toExponential(1)} de la crête`,
            );
            for (const x of ratios) expect(x).toBeLessThanOrEqual(1.44);
            expect(diff / peak).toBeLessThan(1e-4);
          }
        }
        for (const [name, scene, seconds] of [
          ["glisser", dragScene(), 1.3],
          ["scène", rotateScene(), 2.6],
        ] as const) {
          const a = await renderChrome(
            { render: "A", sources: scene },
            seconds,
          );
          log(
            `Chrome A (PannerNode HRTF) ${name} : dérivée seconde × ${a.map((x) => clickRatio(x, FROM, 440, SR).toFixed(2)).join(" ")}`,
          );
        }
        // Latence d'un ConvolverNode, et l'attaque (crête de l'oreille gauche) de face.
        const imp = new Float32Array(SR / 10);
        imp[0] = 1;
        const dirac = new Float32Array(256);
        dirac[0] = 1;
        const [conv] = await renderChrome(
          {
            render: "ref",
            sources: [
              { samples: imp, path: [[0, 0, 0]], hrir: [dirac, dirac] },
            ],
          },
          0.05,
        );
        const firstAbove = (x: Float32Array | undefined, t: number): number =>
          (x ?? new Float32Array(0)).findIndex((v) => Math.abs(v) > t);
        log(
          `Chrome : latence d'un ConvolverNode = ${firstAbove(conv, 0.5)} échantillon(s)`,
        );
        expect(firstAbove(conv, 0.5)).toBe(0);
        const peakAt = (x: Float32Array | undefined): number => {
          let at = 0;
          (x ?? new Float32Array(0)).forEach((v, i, a) => {
            if (Math.abs(v) > Math.abs(a[at] ?? 0)) at = i;
          });
          return at;
        };
        const [aL] = await renderChrome(
          { render: "A", sources: [{ samples: imp, path: [[0, 0, 0]] }] },
          0.05,
        );
        const [cL] = await renderChrome(
          {
            render: "C",
            order: 3,
            layout: "sym",
            left: sym.left,
            right: sym.right,
            sources: [{ samples: imp, path: [[0, 0, 0]] }],
          },
          0.05,
        );
        const q = nearest(set, 0);
        const ms = (n: number): string => ((n / SR) * 1000).toFixed(2);
        log(
          `attaque de face (crête, oreille gauche) : A ${ms(peakAt(aL))} ms, C ${ms(peakAt(cL))} ms, HRIR mesurée ${ms(peakAt(set.left[q]))} ms`,
        );
      }, 600_000);

      it("Chrome : coût hors ligne, 18 sources (11 voix + scène 7.1), immobiles et en mouvement", async () => {
        const seconds = 20;
        const noise = Float32Array.from(
          { length: SR },
          (_, i) => 0.1 * Math.sin(i * 0.37) * Math.sin(i * 0.011),
        );
        const voices = Array.from({ length: 11 }, (_, i) => -100 + i * 20);
        const angles = [...voices, ...SPEAKERS.map(([, a]) => a)];
        const still = angles.map((a) => ({
          samples: noise,
          loop: true,
          path: [[0, a, 0]] as [number, number, number][],
        }));
        const moving = angles.map((a) => ({
          samples: noise,
          loop: true,
          path: sweep(a, a + 360, 0, seconds, 0.05),
        }));
        const rows: string[] = [];
        for (const [label, spec] of [
          ["A PannerNode", { render: "A" }],
          [
            "C complet, GainNode",
            {
              render: "C",
              order: 3,
              layout: "full",
              encoder: "gain",
              left: full.left,
              right: full.right,
            },
          ],
          [
            "C symétrique, GainNode",
            {
              render: "C",
              order: 3,
              layout: "sym",
              encoder: "gain",
              left: sym.left,
              right: sym.right,
            },
          ],
          [
            "C complet, AudioWorklet",
            {
              render: "C",
              order: 3,
              layout: "full",
              encoder: "worklet",
              left: full.left,
              right: full.right,
            },
          ],
          [
            "C symétrique, AudioWorklet",
            {
              render: "C",
              order: 3,
              layout: "sym",
              encoder: "worklet",
              left: sym.left,
              right: sym.right,
            },
          ],
        ] as const) {
          const a = await costChrome({ ...spec, sources: still }, seconds);
          const b = await costChrome({ ...spec, sources: moving }, seconds);
          rows.push(
            `${label} : immobiles ${a.toFixed(2)} %, en mouvement ${b.toFixed(2)} %`,
          );
        }
        log(
          `coût (% d'un cœur, Chrome hors ligne, 48 kHz) :\n  ${rows.join("\n  ")}`,
        );
        expect(rows.length).toBe(5);
      }, 600_000);

      it.skipIf(!LISTEN)(
        "fichiers d'écoute : A (PannerNode), C (ambisonie d'ordre 3), REF (HRIR mesurée, immobile)",
        async () => {
          const out = join(homedir(), ".cache/nodefony-media/ecoute-binaural");
          mkdirSync(out, { recursive: true });
          const work = mkdtempSync(join(tmpdir(), "say-"));
          const speak = (voice: string, text: string): Float32Array => {
            const aiff = join(work, "s.aiff");
            const wav = join(work, "s.wav");
            execFileSync("say", ["-v", voice, "-o", aiff, text]);
            execFileSync("afconvert", [
              "-f",
              "WAVE",
              "-d",
              "LEI16@48000",
              "-c",
              "1",
              aiff,
              wav,
            ]);
            return (
              readWav(readFileSync(wav)).channels[0] ?? new Float32Array(0)
            );
          };
          const pad = (
            parts: readonly [number, Float32Array][],
            seconds: number,
          ): Float32Array => {
            const x = new Float32Array(Math.round(seconds * SR));
            for (const [at, s] of parts)
              x.set(
                s.subarray(0, Math.max(0, x.length - Math.round(at * SR))),
                Math.round(at * SR),
              );
            return x;
          };
          const V = [
            "Jacques",
            "Flo (Français (France))",
            "Eddy (Français (France))",
            "Grandma (Français (France))",
            "Grandpa (Français (France))",
          ];
          const story = speak(
            V[0] ?? "Jacques",
            "Bonjour. Je parle devant vous, au centre. Écoutez le timbre de ma voix, et sa place : elle doit rester nette, droit devant, sans écho ni flou. Je continue de parler pour vous laisser le temps de comparer.",
          );
          const storyLen = story.length / SR + 0.5;
          const table = [
            [-60, "Je suis à soixante degrés, à gauche."],
            [-30, "Je suis à trente degrés, à gauche."],
            [0, "Je suis au centre, droit devant."],
            [30, "Je suis à trente degrés, à droite."],
            [60, "Je suis à soixante degrés, à droite."],
          ] as const;
          let t = 0.3;
          const tableSources = table.map(([az, text], i) => {
            const s = speak(V[i % V.length] ?? "Jacques", text);
            const at = t;
            t += s.length / SR + 0.4;
            return { az, parts: [[at, s]] as [number, Float32Array][] };
          });
          const tableLen = t + 0.3;
          const names = {
            L: "Avant gauche",
            R: "Avant droite",
            C: "Centre",
            BL: "Arrière gauche",
            BR: "Arrière droite",
            SL: "Côté gauche",
            SR: "Côté droit",
          } as const;
          t = 0.3;
          const idSources = SPEAKERS.map(([label, az]) => {
            const s = speak("Jacques", names[label]);
            const at = t;
            t += s.length / SR + 0.5;
            return { az, parts: [[at, s]] as [number, Float32Array][] };
          });
          const idLen = t + 0.3;
          const loops = SPEAKERS.map(([label], i) =>
            speak(V[i % V.length] ?? "Jacques", `${names[label]}. `),
          );
          const ref = (az: number): [Float32Array, Float32Array] => {
            const q = nearest(set, az);
            return [
              set.left[q] ?? new Float32Array(0),
              set.right[q] ?? new Float32Array(0),
            ];
          };
          const scenes: [string, number, IBenchSource[], boolean][] = [
            [
              "01-voix-de-face",
              storyLen,
              [
                {
                  samples: pad([[0.2, story]], storyLen),
                  path: [[0, 0, 0]],
                  hrir: ref(0),
                },
              ],
              true,
            ],
            [
              "02-voix-qui-tourne",
              storyLen,
              [
                {
                  samples: pad([[0.2, story]], storyLen),
                  path: sweep(0, 360, 0.2, storyLen, 0.01),
                },
              ],
              false,
            ],
            [
              "03-table-ronde",
              tableLen,
              tableSources.map((s) => ({
                samples: pad(s.parts, tableLen),
                path: [[0, s.az, 0]],
                hrir: ref(s.az),
              })),
              true,
            ],
            [
              "04-71-chaque-enceinte",
              idLen,
              idSources.map((s) => ({
                samples: pad(s.parts, idLen),
                path: [[0, s.az, 0]],
                hrir: ref(s.az),
              })),
              true,
            ],
            [
              "05-71-scene-qui-tourne",
              16,
              SPEAKERS.map(([, az], i) => ({
                samples: loops[i] ?? new Float32Array(0),
                loop: true,
                path: sweep(az, az + 360, 0.5, 15.5, 0.01),
              })),
              false,
            ],
          ];
          const html: string[] = [];
          for (const [name, seconds, sources, withRef] of scenes) {
            const renders: [string, IBenchSpec][] = [
              ["A", { render: "A", sources }],
              [
                "C",
                {
                  render: "C",
                  order: 3,
                  layout: "sym",
                  left: sym.left,
                  right: sym.right,
                  sources,
                },
              ],
            ];
            if (withRef) renders.push(["REF", { render: "ref", sources }]);
            html.push(`<h2>${name}</h2>`);
            for (const [tag, spec] of renders) {
              const st = await renderChrome(spec, seconds);
              // Même niveau pour tous : −23 dBFS efficaces (deux voies), crête bornée à −1 dBFS.
              let e = 0;
              let pk = 0;
              for (const x of st)
                for (const v of x) {
                  e += v * v;
                  pk = Math.max(pk, Math.abs(v));
                }
              const rms = Math.sqrt(e / (2 * (st[0]?.length ?? 1)));
              const g = Math.min(10 ** (-23 / 20) / rms, 10 ** (-1 / 20) / pk);
              const file = `${name}-${tag}.wav`;
              writeFileSync(
                join(out, file),
                writeWav(
                  SR,
                  st.map((x) => x.map((v) => v * g)),
                ),
              );
              html.push(
                `<p><b>${tag}</b> <audio controls preload="none" src="${file}"></audio> <small>gain ${(20 * Math.log10(g)).toFixed(1)} dB</small></p>`,
              );
            }
          }
          writeFileSync(
            join(out, "index.html"),
            `<!doctype html><meta charset="utf-8"><title>Écoute binaurale — D22</title><body style="font-family:sans-serif;max-width:52rem;margin:2rem auto">
<h1>Écoute au casque — D22, étape 1</h1>
<p><b>A</b> : le PannerNode HRTF de Chrome (aujourd'hui). <b>C</b> : l'ambisonie d'ordre 3, décodeur MagLS tiré de SADIE II (tête KU100). <b>REF</b> : la réponse mesurée de la même tête, sans ambisonie (la cible, immobile seulement). Même niveau efficace pour tous.</p>
<p>À écouter : la netteté et la place de la voix de face ; les clics quand ça bouge ; si chaque enceinte du 7.1 est à sa place ; le timbre (C doit sonner comme REF).</p>
${html.join("\n")}</body>`,
          );
          rmSync(work, { recursive: true, force: true });
          log(`fichiers d'écoute : ${out}/index.html`);
        },
        600_000,
      );
    });
  },
);

/** Les filtres d'un décodeur du banc, sous la forme de la lib. */
const asFilters = (d: IDecoder): IBinauralFilters => ({
  order: d.order === 1 ? 1 : d.order === 2 ? 2 : 3,
  rate: d.rate,
  left: d.left,
  right: d.right,
});
/** Un décodeur du banc depuis des filtres de la lib. */
const asDecoder = (f: IBinauralFilters, from: IDecoder): IDecoder => ({
  ...from,
  rate: f.rate,
  taps: f.left[0]?.length ?? 0,
  left: [...f.left],
  right: [...f.right],
});
/** Entiers 16 bits, un facteur par filtre (la crête du filtre ↦ 32 767). */
function quantize(d: IDecoder): { scales: Float64Array; data: Int16Array } {
  const all = [...d.left, ...d.right];
  const scales = new Float64Array(all.length);
  const data = new Int16Array(all.length * d.taps);
  all.forEach((h, f) => {
    let peak = 0;
    for (const v of h) peak = Math.max(peak, Math.abs(v));
    const s = peak / 32767;
    scales[f] = s;
    for (let i = 0; i < d.taps; i++)
      data[f * d.taps + i] = s === 0 ? 0 : Math.round((h[i] ?? 0) / s);
  });
  return { scales, data };
}
function dequantize(d: IDecoder, q: ReturnType<typeof quantize>): IDecoder {
  const k = d.left.length;
  const at = (f: number): Float32Array =>
    Float32Array.from(
      q.data.subarray(f * d.taps, (f + 1) * d.taps),
      (v) => v * (q.scales[f] ?? 0),
    );
  return {
    ...d,
    left: Array.from({ length: k }, (_, f) => at(f)),
    right: Array.from({ length: k }, (_, f) => at(k + f)),
  };
}
/** Le pire écart par tiers d'octave (dB) entre deux décodeurs, sur une grille de directions, et l'erreur d'énergie (dB sous le signal). */
function compare(a: IDecoder, b: IDecoder): { worst: number; error: number } {
  let worst = 0;
  let sig = 0;
  let err = 0;
  for (let el = -80; el <= 80; el += 20)
    for (let az = -180; az < 180; az += 15) {
      const [al, ar] = decodedHrir(a, az, el);
      const [bl, br] = decodedHrir(b, az, el);
      for (const [x, y] of [
        [al, bl],
        [ar, br],
      ] as const) {
        const tx = thirdOctaves(x, a.rate);
        const ty = thirdOctaves(y, b.rate);
        for (let i = 0; i < tx.length; i++)
          worst = Math.max(worst, Math.abs((tx[i] ?? 0) - (ty[i] ?? 0)));
        if (a.rate === b.rate)
          for (let i = 0; i < x.length; i++) {
            sig += (x[i] ?? 0) ** 2;
            err += ((x[i] ?? 0) - (y[i] ?? 0)) ** 2;
          }
      }
    }
  return { worst, error: sig === 0 ? 0 : 10 * Math.log10(err / sig) };
}

describe.skipIf(SADIE === null)(
  "binaural — les filtres livrés (D22, étape 2)",
  () => {
    let full: IDecoder;
    let set48Count = 0;
    beforeAll(() => {
      const set = readSadie(SADIE ?? "", SR);
      set48Count = set.az.length;
      full = designDecoder(set, {
        order: 3,
        cutoff: 2000,
        symmetric: false,
      });
    }, 60_000);

    it.skipIf(process.env["BINAURAL_WRITE"] !== "1")(
      "écrit web/spatial/ku100.ts (BINAURAL_WRITE=1)",
      () => {
        const q = quantize(full);
        const bytes = new Uint8Array(q.data.length * 2);
        const view = new DataView(bytes.buffer);
        q.data.forEach((v, i) => view.setInt16(2 * i, v, true));
        const b64 = Buffer.from(bytes).toString("base64");
        const lines = b64.match(/.{1,96}/g) ?? [];
        const scales = Array.from(q.scales, (s) => `  ${s},`).join("\n");
        const src = `/**
 * \`media/web/spatial/ku100\` — le décodeur binaural de la tête Neumann
 * KU100 (ADR \`0034-media-contrat.md\`, D22) : 16 filtres par oreille, un par
 * canal ambisonique d'ordre 3 (AmbiX : ACN, SN3D), à donner au mode casque :
 *
 *   const { KU100 } = await import("#media/web/spatial/ku100");
 *   console.listen({ mode: "binaural" }, { decoder: KU100 });
 *
 * Une entrée à part : chargée au premier passage au casque, elle ne pèse
 * rien sur une console qui n'y va pas. Tout \`IBinauralFilters\` la remplace
 * (une autre tête, des HRTF mesurées sur l'auditeur).
 *
 * Données dérivées de : SADIE II Database, version 2-2, AudioLab, University
 * of York (G. Kearney ; mesures C. Armstrong, L. Thresh), Zenodo, 2024,
 * doi:10.5281/zenodo.12092466 — Apache License 2.0. Article : C. Armstrong,
 * L. Thresh, D. Murphy, G. Kearney, « A Perceptual Evaluation of Individual
 * and Non-Individual HRTFs: A Case Study of the SADIE II Database », Applied
 * Sciences 8(11), 2029, 2018, doi:10.3390/app8112029.
 *
 * Modifications (Apache 2.0, § 4 b) : aucune HRIR n'est redistribuée. Ce
 * fichier porte un décodeur CALCULÉ depuis les ${set48Count} HRIR du sujet D1
 * (KU100) à 48 kHz : moindres carrés pondérés par l'angle solide, MagLS
 * au-dessus de 2 kHz (Schörkhuber, Zaunschirm, Höldrich, DAGA 2018), retard
 * commun retiré puis rendu, ${full.taps} points, entiers 16 bits avec un
 * facteur par filtre (écart mesuré aux flottants : ${compare(full, dequantize(full, q)).worst.toFixed(3)} dB au pire tiers
 * d'octave). Attribution : le fichier NOTICE à la racine de la lib.
 *
 * FICHIER GÉNÉRÉ — ne pas modifier à la main :
 *   BINAURAL_BENCH=1 BINAURAL_WRITE=1 npx vitest run frontend/src/tests/clientMediaBinauralBench.test.ts
 */
import type { IBinauralFilters } from "../../model/spatial";

/** Le facteur de chaque filtre (gauche 0 à 15, puis droite 0 à 15). */
const SCALES = [
${scales}
];

/** Les filtres, entiers 16 bits petit-boutistes, à la suite ; base64. */
const DATA = \`
${lines.join("\n")}
\`;

function unpack(): IBinauralFilters {
  // \`atob\` ignore les blancs (« forgiving-base64 decode », HTML Living Standard).
  const bin = atob(DATA);
  const taps = bin.length / 2 / SCALES.length;
  const filters = SCALES.map((scale, f) => {
    const h = new Float32Array(taps);
    for (let i = 0; i < taps; i++) {
      const at = 2 * (f * taps + i);
      const v = bin.charCodeAt(at) | (bin.charCodeAt(at + 1) << 8);
      h[i] = (v < 0x8000 ? v : v - 0x10000) * scale;
    }
    return h;
  });
  return Object.freeze({
    order: 3,
    rate: ${full.rate},
    left: Object.freeze(filters.slice(0, 16)),
    right: Object.freeze(filters.slice(16)),
  });
}

/** Le décodeur de la tête KU100 (SADIE II), ordre 3, 48 kHz. */
export const KU100: IBinauralFilters = unpack();
`;
        writeFileSync(
          join(import.meta.dirname, "../src/web/spatial/ku100.ts"),
          src,
        );
        log(`ku100.ts écrit : ${src.length} octets`);
      },
      120_000,
    );

    it("entiers 16 bits face aux flottants : aucun écart mesurable", () => {
      const q = quantize(full);
      const c = compare(full, dequantize(full, q));
      log(
        `16 bits : pire tiers d'octave ${c.worst.toFixed(4)} dB, erreur ${c.error.toFixed(1)} dB sous le signal`,
      );
      expect(c.worst).toBeLessThan(0.05);
      expect(c.error).toBeLessThan(-80);
    }, 120_000);

    it("48 kHz rééchantillonné vers 44,1 kHz face au jeu calculé à 44,1 kHz", () => {
      // SADIE a converti son jeu à 44,1 kHz comme un SIGNAL (l'amplitude des
      // échantillons gardée) : la réponse de chaque filtre y perd 44 100/48 000
      // (−0,74 dB, gain continu 0,651 contre 0,712 de face). Un filtre doit
      // garder sa réponse en fréquence : le jeu est remis à ce gain.
      const raw44 = readSadie(SADIE ?? "", 44100);
      const k = 48000 / 44100;
      const set44 = {
        ...raw44,
        left: raw44.left.map((h) => h.map((v) => v * k)),
        right: raw44.right.map((h) => h.map((v) => v * k)),
      };
      // Le rééchantillonneur seul, sur les HRIR mesurées.
      const set48 = readSadie(SADIE ?? "", SR);
      let worstHrir = 0;
      for (let q = 0; q < set48.az.length; q += 97) {
        const one = {
          order: 1 as const,
          rate: SR,
          left: [0, 1, 2, 3].map(() => set48.left[q] ?? new Float32Array(1)),
          right: [0, 1, 2, 3].map(() => set48.right[q] ?? new Float32Array(1)),
        };
        const r = binauralFiltersAt(one, 44100);
        // Le MÊME fichier (même azimut, même élévation) : au pôle, tous les
        // azimuts sont la même direction et le plus proche en prendrait un autre.
        let p = -1;
        for (let j = 0; j < set44.az.length && p < 0; j++)
          if (set44.az[j] === set48.az[q] && set44.el[j] === set48.el[q]) p = j;
        if (p < 0) continue;
        for (const [x, y] of [
          [r.left[0], set44.left[p]],
          [r.right[0], set44.right[p]],
        ] as const) {
          const tx = thirdOctaves(x ?? [], 44100);
          const ty = thirdOctaves(y ?? [], 44100);
          for (let i = 0; i < tx.length; i++) {
            const d = Math.abs((tx[i] ?? 0) - (ty[i] ?? 0));
            worstHrir = Math.max(worstHrir, d);
          }
        }
      }
      log(
        `HRIR mesurées, 48 kHz rééchantillonnées face au jeu à 44,1 kHz : pire tiers d'octave ${worstHrir.toFixed(3)} dB`,
      );
      expect(worstHrir).toBeLessThan(0.1);
      const dec44 = designDecoder(set44, {
        order: 3,
        cutoff: 2000,
        symmetric: false,
      });
      const res = asDecoder(binauralFiltersAt(asFilters(full), 44100), full);
      // Deux décodeurs calculés chacun de son côté : ils diffèrent sur
      // quelques creux (le pire tiers ci-dessous) ; ce qui compte, c'est leur
      // écart à la MESURE, plus bas.
      const c = compare(dec44, res);
      const d44 = diffuseError(set44, dec44);
      const dRes = diffuseError(set44, res);
      log(
        `rééchantillonné (${res.taps} points) : pire tiers d'octave face au jeu à 44,1 kHz ${c.worst.toFixed(2)} dB`,
      );
      log(
        `champ diffus face à la mesure à 44,1 kHz : calculé ${Array.from(d44, (x) => x.toFixed(1)).join(" ")}`,
      );
      log(
        `                                         rééchantillonné ${Array.from(dRes, (x) => x.toFixed(1)).join(" ")}`,
      );
      for (const [, az] of SPEAKERS) {
        const a = directionError(set44, dec44, az);
        const b = directionError(set44, res, az);
        const mean = (e: Float64Array): number =>
          e.reduce((s, x) => s + Math.abs(x), 0) / e.length;
        log(
          `  ${az}° : écart moyen à la mesure, calculé ${mean(a.left).toFixed(2)}/${mean(a.right).toFixed(2)} dB, rééchantillonné ${mean(b.left).toFixed(2)}/${mean(b.right).toFixed(2)} dB ; ITD ${a.itdDecoded.toFixed(0)} / ${b.itdDecoded.toFixed(0)} µs`,
        );
        expect(Math.abs(a.itdDecoded - b.itdDecoded)).toBeLessThan(10);
      }
      for (let i = 0; i < dRes.length; i++)
        expect(Math.abs(dRes[i] ?? 0)).toBeLessThanOrEqual(1);
    }, 180_000);
  },
);
