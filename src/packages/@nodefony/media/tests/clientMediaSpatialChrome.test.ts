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
 * - la DERNIÈRE place est atteinte (au casque, le canal Y du bus
 *   ambisonique, ACN 1, vaut ce que dit `sphericalHarmonics`) ;
 * - au casque (D22) une voix (16 gains) puis une SCÈNE 7.1 qui tourne (7
 *   canaux × 16 gains : le pire geste de la console, relevé par Fable, I-1),
 *   relevées sur Y avant le décodeur — linéaire et invariant, il ne crée
 *   pas de saut que les gains n'ont pas. La scène est jugée GAIN PAR GAIN
 *   (ses 7 gains de Y, relevés à leur branchement) : le verrou de Chromium
 *   fige un paramètre à la fois, ce qui ne se reconnaît pas sur leur somme ;
 * - au casque comme en balance, la sortie d'une source constante (les
 *   gains eux-mêmes) n'a aucun saut (D5) : tout écart d'un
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
 * CE QUI EST JUGÉ, ET QUAND. Aucune exception, aucune place refusée, la
 * dernière place atteinte : la justesse, jugée TOUJOURS — elle s'attend à
 * l'horloge du contexte (le son rendu), pas à celle du mur. Le compte des
 * sauts, lui, est un critère de TEMPS RÉEL : le glissé court contre le fil
 * audio d'un contexte qui tourne, et une machine saturée rend ses quantums
 * en retard ou la page écrit ses places en retard — des sauts qui ne sont
 * pas ceux de la lib (charge 300, 22/12 : 3 sauts pour 3 admis, pire 0,048
 * pour 0,05 : au bord du rouge sans rien de changé). Il est tenu machine
 * libre — la page jamais figée plus d'une rampe pendant le glissé, et le
 * témoin de charge (`machineWitness.ts`) — et dit « NON JUGÉ » sinon ; la continuité des
 * rampes hors de toute course est prouvée hors ligne (`clientMediaSpatial`).
 *
 * Sans Chrome : sauté, en le disant.
 */
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import {
  judgeLive,
  watchMachine,
  type IMachineLoad,
  type IMachineWitness,
} from "./machineWitness";
import { SPATIAL_GLIDE_S } from "../src/web/spatial/Spatializer";
import { LIFE_MS, RUN_MS, WAIT_MS } from "./patience";
import { bundleIife, openBenchPage, serve, type IBench } from "./playerBench";

// Les délais de ce banc ne sont que des bornes de vie (`patience.ts`).
vi.setConfig({ testTimeout: LIFE_MS });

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
  /** Au casque : Y à la fin, et ce qu'il doit valoir ; `null` en balance. */
  heard: number | null;
  wanted: number | null;
  /** La balance finale (`StereoPannerNode.pan`) ; `null` au casque. */
  pan: number | null;
  /** Coût moyen d'une place, en µs. */
  us: number;
  /**
   * Le plus long silence de la page entre deux tours du glissé, en ms, hors
   * du temps de `place()` : 6 à 11 ms machine libre, 170 à 325 ms sous charge
   * (22/12).
   */
  stall: number;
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
    let witness: IMachineWitness | null = null;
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
      witness = await watchMachine(chrome, "spatialisation au banc Chrome");
    }, LIFE_MS);

    afterAll(async () => {
      await witness?.close();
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
      mode: "binaural" | "scene" | "stereo",
    ): Promise<IDragResult> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<IDragResult>(
        `(async () => {
          const ctx = new AudioContext({ sampleRate: 44100, latencyHint: ${JSON.stringify(latencyHint)} });
          await ctx.resume();
          let balance = null;
          const createStereoPanner = ctx.createStereoPanner.bind(ctx);
          ctx.createStereoPanner = () => (balance = createStereoPanner());
          const kind = ${JSON.stringify(mode)};
          const binaural = kind !== "stereo";
          // Des sources constantes : une par canal de la scène, d'un niveau différent.
          const offsets = kind === "scene" ? [0.3, 0.25, 0.2, 0.15, 0.1, 0.12, 0.08, 0.05] : [1];
          // Au casque, sans décodeur : la sortie est le bus de 18 canaux.
          // Les gains qui écrivent Y (l'entrée 3 du bus de 18 canaux), relevés
          // au branchement : la scène en a un par canal, à mesurer UN PAR UN.
          const gains = [];
          const connect = AudioNode.prototype.connect;
          AudioNode.prototype.connect = function (to, out, at) {
            if (to instanceof ChannelMergerNode && to.numberOfInputs === 18 && at === 3) gains.push(this);
            return connect.apply(this, arguments);
          };
          let s;
          try {
            s = kind === "scene"
              ? Spatial.createScene(ctx, "music", "7.1", { mode: "binaural" }, 0)
              : Spatial.createSpatializer(ctx, "voice", { mode: binaural ? "binaural" : "stereo" }, {});
          } finally {
            AudioNode.prototype.connect = connect;
          }
          if (binaural && gains.length !== offsets.length - (kind === "scene" ? 1 : 0))
            throw new Error("gains de Y introuvables : " + gains.length);
          // Canaux relevés : Y (ou la balance), puis chaque gain de Y de la scène.
          const tracks = kind === "scene" ? 1 + gains.length : 1;
          const merge = ctx.createChannelMerger(offsets.length);
          offsets.forEach((offset, c) => {
            const k = new ConstantSourceNode(ctx, { offset });
            k.connect(merge, 0, c);
            k.start();
          });
          merge.connect(s.input);
          // Le relevé du son, SUR LE FIL AUDIO (un worklet) : un
          // ScriptProcessor, sur le fil principal, perd des morceaux quand la
          // page est étouffée (charge 40, mesuré le 12/12 : des « sauts » de
          // 0,097 qui n'étaient que des trous du relevé). Chaque morceau dit
          // sa trame : un trou du relevé se voit, et n'est pas compté.
          const recorder = \`registerProcessor("bench-rec", class extends AudioWorkletProcessor {
            constructor(o) { super(); this.n = o.processorOptions.tracks; this.fresh(); this.at = 0; }
            fresh() { this.bufs = Array.from({ length: this.n }, () => new Float32Array(${CAPTURE})); this.fill = 0; }
            process(inputs) {
              const x = inputs[0];
              if (x === undefined || x.length < this.n) return true;
              if (this.fill === 0) this.at = currentFrame;
              for (let c = 0; c < this.n; c++) this.bufs[c].set(x[c], this.fill);
              this.fill += x[0].length;
              if (this.fill === ${CAPTURE}) {
                this.port.postMessage({ at: this.at, data: this.bufs }, this.bufs.map((b) => b.buffer));
                this.fresh();
              }
              return true;
            }
          });\`;
          await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([recorder], { type: "text/javascript" })));
          const rec = [];
          let recording = true;
          const capture = new AudioWorkletNode(ctx, "bench-rec", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: tracks, channelCountMode: "explicit", channelInterpretation: "discrete", processorOptions: { tracks } });
          capture.port.onmessage = (e) => { if (recording) rec.push(e.data); };
          if (binaural) {
            // Y (ACN 1), le canal 3 du bus : il suit l'azimut.
            const split = ctx.createChannelSplitter(18);
            const pick = new GainNode(ctx, { channelCount: 1, channelCountMode: "explicit" });
            s.output.connect(split);
            split.connect(pick, 3);
            if (tracks === 1) pick.connect(capture);
            else {
              const each = ctx.createChannelMerger(tracks);
              pick.connect(each, 0, 0);
              gains.forEach((g, c) => g.connect(each, 0, 1 + c));
              each.connect(capture);
            }
          } else s.output.connect(capture);
          capture.connect(ctx.destination);
          const channel = new MessageChannel();
          const tick = () => new Promise((r) => { channel.port1.onmessage = r; channel.port2.postMessage(0); });
          let calls = 0, errors = 0, first = null, seen = -1, az = 0, dir = 1, cost = 0;
          // Le plus long silence de la page entre deux tours du glissé, hors
          // du temps de place() : ce que la MACHINE lui a refusé.
          let stall = 0, lastTick = performance.now();
          const t0 = performance.now();
          // Le temps du glissement, et au moins 120 places : une machine chargée
          // rend ses quantums par paquets (77 places en ${DRAG_MS} ms à la
          // charge 40, mesuré le 12/12) — le compte ne doit pas dépendre d'elle.
          // Au-delà de la patience, c'est dit : le fil audio ne rend plus rien.
          const going = () => {
            const ms = performance.now() - t0;
            if (calls < 120 && ms > ${WAIT_MS})
              throw new Error("glissé : " + calls + " places en " + ${WAIT_MS} + " ms — le contexte ne rend plus ses quantums");
            return ms < ${DRAG_MS} || calls < 120;
          };
          while (going()) {
            await tick();
            stall = Math.max(stall, performance.now() - lastTick);
            lastTick = performance.now();
            const now = ctx.currentTime;
            if (now === seen) continue;
            seen = now;
            if (Math.floor((performance.now() - t0) / 120) % 2 === 1) continue;
            az += 2 * dir;
            if (Math.abs(az) >= 150) dir = -dir;
            try {
              const t = performance.now();
              if (kind === "scene") s.place({ azimuth: az, elevation: 0, distance: Spatial.REFERENCE_DISTANCE_M });
              else s.place({ azimuth: az });
              cost += performance.now() - t;
              lastTick = performance.now();
              calls++;
            }
            catch (e) { errors++; first ??= String(e).slice(0, 240); }
          }
          // La dernière place doit être ATTEINTE dans le relevé : deux
          // glissements au plus, et de la marge — 0,3 s de SON rendu après
          // elle, comptées à l'horloge du contexte. « 400 ms » au mur ne
          // garantissaient pas, machine saturée, que le fil audio les ait
          // rendues : le relevé s'arrêtait en pleine rampe.
          const reached = Math.ceil((ctx.currentTime + 0.3) * ctx.sampleRate);
          const settledAt = performance.now();
          while (rec.length === 0 || rec[rec.length - 1].at + ${CAPTURE} < reached) {
            if (performance.now() - settledAt > ${WAIT_MS})
              throw new Error("relevé : 0,3 s de son après la dernière place pas rendues en " + ${WAIT_MS} + " ms");
            await new Promise((r) => setTimeout(r, 20));
          }
          recording = false;
          const pan = binaural ? null : balance.pan.value;
          await ctx.close();
          const track = (c) => {
            const y = new Float32Array(rec.length * ${CAPTURE});
            rec.forEach((b, j) => y.set(b.data[c], j * ${CAPTURE}));
            return y;
          };
          // Un morceau qui ne suit pas le précédent : la jonction n'est pas comparée.
          const joins = new Set(rec.flatMap((b, j) =>
            j > 0 && b.at !== rec[j - 1].at + ${CAPTURE} ? [j * ${CAPTURE}] : []));
          // Chaque écart est jugé sur UN gain (la scène : ses 7 gains de Y, un
          // par un ; sinon la sortie, qui n'en porte qu'un). Un même instant
          // ne compte qu'une fois : un quantum rendu en retard touche tous
          // les gains ensemble.
          const frozenAt = new Set(), jumpsAt = new Set();
          let worst = 0;
          for (let c = tracks === 1 ? 0 : 1; c < tracks; c++) {
            const y = track(c);
            for (let i = 129; i + 2 < y.length; i++) {
              if (joins.has(i)) continue;
              const d = Math.abs(y[i] - y[i - 1]);
              if (d <= 1e-3) continue;
              let still = true;
              for (let k = i - 128; still && k < i - 1; k++) still = y[k] === y[k + 1];
              if (still && d <= 1.5 * 128 * Math.abs(y[i + 2] - y[i + 1]) + 1e-4) frozenAt.add(i);
              else { jumpsAt.add(i); worst = Math.max(worst, d); }
            }
          }
          const frozen = frozenAt.size, jumps = jumpsAt.size;
          const y = track(0);
          // Ce que Y doit valoir à la dernière place : Σ niveau × Y(angle + rotation).
          let heard = null, wanted = null;
          if (binaural) {
            const sh = new Float64Array(16);
            const at = (a) => { Spatial.sphericalHarmonics(3, a, 0, sh); return sh[1]; };
            wanted = kind === "scene"
              ? Spatial.SPEAKER_LAYOUTS["7.1"].reduce((sum, sp) => sp.lfe ? sum : sum + offsets[sp.channel] * at(sp.azimuth + az), 0)
              : at(az);
            heard = y[y.length - 1];
          }
          return { calls, errors, first, last: az, heard, wanted, pan, stall,
            us: Math.round((cost / Math.max(1, calls)) * 1000), frozen, jumps, worst };
        })()`,
        RUN_MS,
      );
    };

    /** Un glissé, et ce que la machine lui a refusé pendant qu'il courait. */
    const dragged = async (
      latencyHint: AudioContextLatencyCategory,
      mode: "binaural" | "scene" | "stereo",
    ): Promise<{ r: IDragResult; load: IMachineLoad }> => {
      if (witness === null)
        throw new Error("le témoin de charge n'est pas posé");
      const from = await witness.mark();
      const r = await drag(latencyHint, mode);
      const load = await witness.since(from);
      // Le témoin du glissé lui-même : la page figée plus longtemps qu'une
      // rampe entière (`SPATIAL_GLIDE_S`) n'a pas posé « une place par
      // quantum » — la course éprouvée n'a pas eu lieu. Les horloges du
      // témoin général (un fil à part, 10 ms de grain) ne voient pas ces
      // silences du fil principal : charge 400, « page 0 % » et 250 ms figées.
      const frozen = r.stall > SPATIAL_GLIDE_S * 1000;
      return {
        r,
        load: {
          ...load,
          starved: load.starved || frozen,
          text: `${frozen ? "machine SATURÉE — page FIGÉE" : "page servie"} (${r.stall.toFixed(0)} ms au plus entre deux places, une rampe en dure ${SPATIAL_GLIDE_S * 1000}) ; témoin de charge : ${load.text}`,
        },
      };
    };
    /**
     * Le critère des sauts (ses raisons : au test de la balance) : au plus
     * une place sur 50, et aucun saut d'un vrai clic — jugé machine libre.
     */
    const noJump = (what: string, r: IDragResult, load: IMachineLoad): string =>
      judgeLive(
        what,
        `${r.jumps} sauts pour ${r.calls} places (pire ${r.worst.toFixed(4)})`,
        load,
        () => {
          expect(r.jumps).toBeLessThanOrEqual(Math.floor(r.calls / 50));
          expect(r.worst).toBeLessThan(0.05);
        },
      );

    for (const hint of ["playback", "interactive"] as const) {
      for (const [kind, label] of [
        ["binaural", "casque, une voix (16 gains)"],
        ["scene", "casque, une scène 7.1 qui tourne (7 × 16 gains)"],
      ] as const)
        it(`${label} en « ${hint} » : une place par quantum, aucune exception, la dernière atteinte, aucun saut (D5)`, async () => {
          const { r, load } = await dragged(hint, kind);
          expect(r.first).toBeNull();
          expect(r.errors).toBe(0);
          expect(r.calls).toBeGreaterThan(100);
          expect(Math.abs((r.heard ?? NaN) - (r.wanted ?? NaN))).toBeLessThan(
            1e-3,
          );
          // Le critère de la balance, ci-dessous (et ses raisons). Dans la
          // scène, Y somme 7 gains, et le verrou de Chromium n'en fige
          // qu'une partie : sur la SOMME, le quantum n'est pas plat et
          // passait pour un saut de la lib — 6 à 8 par passe, autant que la
          // machine avait de collisions de verrou (rouge sous charge le
          // 22/12 : 7 pour 6 admis). Chaque gain est donc relevé à part : un
          // gain figé y est plat, et compté comme tel.
          const judged = noJump(`${label}, ${hint}`, r, load);
          measures.push(
            `${label}, ${hint} : ${r.calls} places, ${r.us} µs chacune, ${r.errors} refusées, ${r.frozen} quantums figés (verrou), ${r.jumps} autres sauts (pire ${r.worst.toFixed(4)}) — ${judged}`,
          );
        });

      it(`balance stéréo en « ${hint} » : une place par quantum, aucune exception, la dernière atteinte, aucun saut (D5)`, async () => {
        const { r, load } = await dragged(hint, "stereo");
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
        // Machine SATURÉE, ces retards ne se bornent plus : non jugé, et dit.
        const judged = noJump(`balance, ${hint}`, r, load);
        measures.push(
          `balance, ${hint} : ${r.calls} places, ${r.us} µs chacune, ${r.errors} refusées, ${r.frozen} quantums figés (verrou), ${r.jumps} autres sauts (pire ${r.worst.toFixed(4)}) — ${judged}`,
        );
      });
    }
  },
);
