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
  nearest,
  readSadie,
  readWav,
  sadieDir,
  sine,
  sweep,
  THIRDS,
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
