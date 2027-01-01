/**
 * Le COMPRESSEUR et le LIMITEUR du fil audio, posés comme inserts
 * (`console/dynamics.ts` ; ADR `socle-et-kits.md`, § 3.2).
 *
 * Pourquoi pas le `DynamicsCompressorNode` (Web Audio API §1.19) : il plafonne
 * à deux canaux ; il ajoute un pré-retard de 6 ms (§1.19.4) ; son gain de
 * compensation est automatique, et `makeupGain`, qui le coupe, n'est que dans
 * le brouillon de la norme ; la forme de son coude et de ses constantes de
 * temps est laissée au navigateur : le même réglage sonne autrement ailleurs.
 *
 * Ce qui vaut pour les deux :
 *  - UN SEUL GAIN pour tous les canaux : l'image stéréo, la scène 5.1 et les
 *    directions d'un champ ambisonique ne bougent pas ;
 *  - sans réduction, le gain vaut EXACTEMENT 1 : les échantillons sortent
 *    identiques (au retard près pour le limiteur) ;
 *  - rien n'est alloué par bloc.
 *
 * Comme `loudness.worklet.ts`, tout tient dans deux fonctions closes : seul
 * leur TEXTE voyage. N'y référencer aucun symbole du module.
 */
import type { IWorkletProcessor } from "./scope";

export const COMPRESSOR_PROCESSOR = "nodefony-compressor";
export const LIMITER_PROCESSOR = "nodefony-limiter";

type Channels = readonly Float32Array[];

export interface ICompressor {
  /** Réglages en dB et en secondes ; `gain` : le gain de sortie, en dB. */
  process(
    input: Channels,
    output: Channels,
    threshold: number,
    ratio: number,
    knee: number,
    attack: number,
    release: number,
    gain: number,
  ): void;
  /** Plus aucune réduction en cours : du silence donne du silence. */
  readonly idle: boolean;
  /** La plus forte réduction depuis la dernière lecture, en dB (≤ 0). */
  takeReduction(): number;
}

export interface ILimiter {
  /** `ceiling` : le plafond, en dBTP ; `release`, en secondes. */
  process(
    input: Channels,
    output: Channels,
    ceiling: number,
    release: number,
  ): void;
  /** Le retard, en échantillons : exact, fixe. */
  readonly delay: number;
  takeReduction(): number;
}

export interface IDynamicsKernel {
  /**
   * La réduction (dB, ≥ 0) pour un niveau d'entrée : l'identité jusqu'au
   * seuil, le coude AU-DESSUS du seuil sur `knee` dB, puis la droite de pente
   * 1/ratio (les trois parties de Web Audio API §1.19.4). Le coude est la
   * parabole qui raccorde les deux droites sans angle : un choix de la lib, la
   * norme n'en impose pas la forme.
   */
  reduction(
    level: number,
    threshold: number,
    ratio: number,
    knee: number,
  ): number;
  /** Les échantillons de retard du limiteur à cette fréquence. */
  limiterDelay(sampleRate: number): number;
  /** `listen` : seuls les premiers canaux commandent (1 : le W d'un champ ambisonique). */
  createCompressor(
    sampleRate: number,
    channels: number,
    listen: number,
  ): ICompressor;
  createLimiter(sampleRate: number, channels: number): ILimiter;
}

export function dynamicsKernel(): IDynamicsKernel {
  const NEPER = Math.LN10 / 20;
  /** Tient lieu d'un canal absent. */
  const NONE = new Float32Array(0);
  const toDb = (gain: number): number => (gain < 1 ? 20 * Math.log10(gain) : 0);

  const reduction = (
    level: number,
    threshold: number,
    ratio: number,
    knee: number,
  ): number => {
    const over = level - threshold;
    if (!(over > 0)) return 0;
    const slope = 1 - 1 / ratio;
    return over < knee
      ? (slope * over * over) / (2 * knee)
      : slope * (over - knee / 2);
  };

  const createCompressor = (
    sampleRate: number,
    channels: number,
    listen: number,
  ): ICompressor => {
    /**
     * La crête est TENUE 12,5 ms, la demi-période d'un 40 Hz : le gain ne suit
     * pas chaque alternance d'un grave (il le déformerait), et un son tenu est
     * réduit de ce que dit la courbe. Rien n'est retardé.
     */
    const CHUNK = 32;
    const crests = new Float64Array(
      Math.max(1, Math.ceil((0.0125 * sampleRate) / CHUNK)),
    );
    /** Sous ce reste (dB), la réduction est rendue à zéro : −120 dB sous le son. */
    const REST = 1e-5;
    /** Un échantillon infini ne doit pas laisser le gain à zéro pour toujours. */
    const CLIFF = 1e6;
    let at = 0;
    let filled = 0;
    let held = 0;
    let crest = 0;
    let now = 0;
    let deepest = 0;
    let makeup = Number.NaN;
    let gains = new Float64Array(0);
    let link = new Float64Array(0);
    return {
      process(input, output, threshold, ratio, knee, attack, release, gain) {
        const frames = output[0]?.length ?? 0;
        if (gains.length !== frames) {
          gains = new Float64Array(frames);
          link = new Float64Array(frames);
        }
        link.fill(0);
        for (let c = 0; c < listen; c++) {
          const x = input[c] ?? NONE;
          for (let i = 0; i < x.length; i++) {
            const a = Math.abs(x[i] ?? 0);
            if (a > (link[i] ?? 0)) link[i] = a;
          }
        }
        const up = Math.exp(-1 / (attack * sampleRate));
        const down = Math.exp(-1 / (release * sampleRate));
        const wanted = Math.exp(gain * NEPER);
        const from = Number.isNaN(makeup) ? wanted : makeup;
        const step = (wanted - from) / frames;
        makeup = wanted;
        // L'état en variables locales le temps du bloc : écrit dans la
        // fermeture à chaque échantillon, chaque nombre est alloué sur le tas.
        let slot = at;
        let count = filled;
        /* oxlint-disable typescript/no-unnecessary-type-conversion -- le `+` dit à V8 que c'est un nombre : sans lui, il l'alloue encore à chaque échantillon */
        let rising = +crest;
        let kept = +held;
        let cut = +now;
        let worst = +deepest;
        /* oxlint-enable typescript/no-unnecessary-type-conversion */
        // Les réglages ont pu changer : la courbe est relue à chaque bloc,
        // puis seulement quand la crête tenue change.
        let level = -1;
        let target = 0;
        for (let i = 0; i < frames; i++) {
          const a = link[i] ?? 0;
          if (a > rising) rising = a;
          const top = rising > kept ? rising : kept;
          if (top !== level) {
            level = top;
            target =
              top > 0
                ? reduction(
                    20 * Math.log10(top < CLIFF ? top : CLIFF),
                    threshold,
                    ratio,
                    knee,
                  )
                : 0;
          }
          if (cut !== target) {
            cut = target + (cut - target) * (target > cut ? up : down);
            if (target === 0 && cut < REST) cut = 0;
            if (cut > worst) worst = cut;
          }
          const g = cut === 0 ? 1 : Math.exp(-cut * NEPER);
          gains[i] = step === 0 ? g * wanted : g * (from + step * (i + 1));
          if (++count === CHUNK) {
            crests[slot] = rising;
            slot = (slot + 1) % crests.length;
            count = 0;
            rising = 0;
            kept = 0;
            for (let k = 0; k < crests.length; k++) {
              const v = crests[k] ?? 0;
              if (v > kept) kept = v;
            }
          }
        }
        at = slot;
        filled = count;
        crest = rising;
        held = kept;
        now = cut;
        deepest = worst;
        for (let c = 0; c < channels; c++) {
          const x = input[c] ?? NONE;
          const y = output[c] ?? NONE;
          for (let i = 0; i < x.length; i++)
            y[i] = (x[i] ?? 0) * (gains[i] ?? 1);
        }
      },
      get idle() {
        return now === 0 && held === 0 && crest === 0;
      },
      takeReduction() {
        const worst = now > deepest ? now : deepest;
        deepest = 0;
        return worst === 0 ? 0 : -worst;
      },
    };
  };

  /**
   * L'interpolateur ×4 de l'UIT-R BS.1770-4, annexe 2 (ordre 48, 4 phases) :
   * les phases 0 et 1 ; les phases 3 et 2 sont leurs images à l'envers.
   */
  const PHASE_0 = [
    0.001708984375, 0.010986328125, -0.0196533203125, 0.033203125,
    -0.0594482421875, 0.1373291015625, 0.97216796875, -0.102294921875,
    0.047607421875, -0.026611328125, 0.014892578125, -0.00830078125,
  ];
  const PHASE_1 = [
    -0.0291748046875, 0.029296875, -0.0517578125, 0.089111328125,
    -0.16650390625, 0.465087890625, 0.77978515625, -0.2003173828125, 0.1015625,
    -0.0582275390625, 0.0330810546875, -0.0189208984375,
  ];
  const TAPS = 12;
  const BACK = TAPS - 1;
  /**
   * Une phase et son image se calculent ensemble : la part paire P et la part
   * impaire I du filtre, sur 6 sommes et 6 différences ; les deux valeurs
   * sont P + I et P − I, la plus grande en absolu |P| + |I|. Deux fois moins
   * de multiplications, le même résultat.
   */
  const fold = (h: readonly number[], sign: number): Float64Array =>
    Float64Array.from(
      { length: TAPS / 2 },
      (_, k) => ((h[k] ?? 0) + sign * (h[BACK - k] ?? 0)) / 2,
    );
  const even0 = fold(PHASE_0, 1);
  const odd0 = fold(PHASE_0, -1);
  const even1 = fold(PHASE_1, 1);
  const odd1 = fold(PHASE_1, -1);
  /** Ce que l'interpolateur peut faire au plus d'une crête d'échantillon (≈ 2) : en dessous, inutile de le calculer. */
  const reach = (h: readonly number[]): number =>
    h.reduce((sum, v) => sum + Math.abs(v), 0);
  const REACH = Math.max(reach(PHASE_0), reach(PHASE_1));

  /** Une moitié de l'anticipation (s) : la descente du gain dure 5 ms. */
  const HALF_S = 0.0025;
  const halfOf = (sampleRate: number): number =>
    Math.max(8, Math.round(HALF_S * sampleRate));
  const limiterDelay = (sampleRate: number): number =>
    2 * halfOf(sampleRate) + BACK - 2;

  /**
   * Le limiteur à anticipation :
   *
   *   crête vraie → réduction voulue → tenue → relâche → deux moyennes → gain
   *   son ─────────────────── retard ─────────────────────────────────── × ─→
   *
   * Le retard est la longueur des deux moyennes plus celle de l'interpolateur :
   * quand une crête sort, le gain a FINI de descendre sur tous les échantillons
   * dont elle est faite. Deux moyennes glissantes à la suite donnent une pente
   * sans angle : aucun clic.
   *
   * Les réductions sont des ENTIERS (en 2⁻³⁰) : une somme glissante d'entiers
   * ne dérive pas, et le gain revient à 1 exactement.
   */
  const createLimiter = (sampleRate: number, channels: number): ILimiter => {
    const ONE = 2 ** 30;
    /** Le gain peut encore bouger sous l'interpolateur : la marge qui couvre ce reste (dB ; 0,00001 au pire cherché). */
    const MARGIN_DB = 0.01;
    const half = halfOf(sampleRate);
    const delay = limiterDelay(sampleRate);
    const hold = delay + 1;
    const lines = Array.from(
      { length: channels },
      () => new Float32Array(delay),
    );
    const tails = Array.from(
      { length: channels },
      () => new Float32Array(BACK),
    );
    let head = 0;
    let work = new Float32Array(0);
    let peaks = new Float64Array(0);
    let gains = new Float64Array(0);
    // La plus forte réduction des `hold` derniers échantillons : une file décroissante.
    const queue = new Float64Array(hold + 1);
    const stamps = new Float64Array(hold + 1);
    let first = 0;
    let size = 0;
    let clock = 0;
    let env = 0;
    const boxA = new Float64Array(half);
    const boxB = new Float64Array(half);
    let box = 0;
    let sumA = 0;
    let sumB = 0;
    const scale = 1 / (ONE * half * half);
    let lowest = 1;
    /** Ce canal peut-il passer le plafond ? Si oui, sa crête vraie entre dans `peaks`. */
    const listen = (
      x: Float32Array,
      tail: Float32Array,
      frames: number,
      limit: number,
    ): boolean => {
      work.set(tail);
      if (x.length === frames) work.set(x, BACK);
      else work.fill(0, BACK);
      // Pas de `subarray` : une vue allouée par canal et par bloc.
      for (let i = 0; i < BACK; i++) tail[i] = work[frames + i] ?? 0;
      let top = 0;
      for (let i = 0; i < work.length; i++) {
        const a = Math.abs(work[i] ?? 0);
        if (a > top) top = a;
      }
      if (top * REACH <= limit) return false;
      for (let i = 0; i < frames; i++) {
        let p0 = 0;
        let i0 = 0;
        let p1 = 0;
        let i1 = 0;
        for (let k = 0; k < TAPS / 2; k++) {
          // Le premier coefficient va à l'échantillon le plus récent.
          const a = work[i + BACK - k] ?? 0;
          const b = work[i + k] ?? 0;
          const s = a + b;
          const d = a - b;
          p0 += s * (even0[k] ?? 0);
          i0 += d * (odd0[k] ?? 0);
          p1 += s * (even1[k] ?? 0);
          i1 += d * (odd1[k] ?? 0);
        }
        let m = Math.abs(work[i + BACK] ?? 0);
        const m0 = Math.abs(p0) + Math.abs(i0);
        const m1 = Math.abs(p1) + Math.abs(i1);
        if (m0 > m) m = m0;
        if (m1 > m) m = m1;
        if (m > (peaks[i] ?? 0)) peaks[i] = m;
      }
      return true;
    };
    return {
      delay,
      process(input, output, ceiling, release) {
        const frames = output[0]?.length ?? 0;
        if (gains.length !== frames) {
          gains = new Float64Array(frames);
          peaks = new Float64Array(frames);
          work = new Float32Array(BACK + frames);
        }
        const limit = Math.exp((ceiling - MARGIN_DB) * NEPER);
        peaks.fill(0);
        let loud = false;
        for (let c = 0; c < channels; c++)
          if (listen(input[c] ?? NONE, tails[c] ?? NONE, frames, limit))
            loud = true;
        // Au repos, tout est à zéro : il ne reste que le retard.
        const active = loud || size > 0 || env > 0 || sumB > 0;
        if (active) {
          const fall = Math.exp(-1 / (release * sampleRate));
          // L'état en variables locales, lu par `+` : voir le compresseur.
          let front = first;
          let length = size;
          let slot = box;
          /* oxlint-disable typescript/no-unnecessary-type-conversion -- même raison */
          let tick = +clock;
          let level = +env;
          let a = +sumA;
          let b = +sumB;
          let least = +lowest;
          /* oxlint-enable typescript/no-unnecessary-type-conversion */
          for (let i = 0; i < frames; i++) {
            const p = peaks[i] ?? 0;
            const cut = p > limit ? Math.ceil((1 - limit / p) * ONE) : 0;
            tick++;
            if (length > 0 && (stamps[front] ?? 0) <= tick - hold) {
              front = (front + 1) % queue.length;
              length--;
            }
            if (cut > 0) {
              while (
                length > 0 &&
                (queue[(front + length - 1) % queue.length] ?? 0) <= cut
              )
                length--;
              const last = (front + length) % queue.length;
              queue[last] = cut;
              stamps[last] = tick;
              length++;
            }
            const held = length > 0 ? (queue[front] ?? 0) : 0;
            level = Math.floor(level * fall);
            if (held > level) level = held;
            a += level - (boxA[slot] ?? 0);
            boxA[slot] = level;
            b += a - (boxB[slot] ?? 0);
            boxB[slot] = a;
            if (++slot === half) slot = 0;
            const g = 1 - b * scale;
            gains[i] = g;
            if (g < least) least = g;
          }
          clock = tick;
          first = front;
          size = length;
          env = level;
          box = slot;
          sumA = a;
          sumB = b;
          lowest = least;
        }
        let next = head;
        for (let c = 0; c < channels; c++) {
          const x = input[c] ?? NONE;
          const y = output[c] ?? NONE;
          const line = lines[c] ?? NONE;
          next = head;
          for (let i = 0; i < frames; i++) {
            const late = line[next] ?? 0;
            line[next] = x[i] ?? 0;
            if (++next === delay) next = 0;
            y[i] = active ? late * (gains[i] ?? 1) : late;
          }
        }
        head = next;
      },
      takeReduction() {
        const worst = Math.min(lowest, 1 - sumB * scale);
        lowest = 1;
        return toDb(worst);
      },
    };
  };

  return { reduction, limiterDelay, createCompressor, createLimiter };
}

interface IParamDescriptor {
  readonly name: string;
  readonly defaultValue: number;
  readonly automationRate: "k-rate";
}

/** Ce que le nœud passe au processeur (`processorOptions`). */
export interface IDynamicsProcessorOptions {
  readonly channels: number;
  /** Compresseur : les premiers canaux qui commandent ; absent, tous. */
  readonly listen?: number;
}

/** Ce que les processeurs lisent de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.3). */
export interface IDynamicsScope {
  readonly sampleRate: number;
  AudioWorkletProcessor: new () => IWorkletProcessor;
  registerProcessor(
    name: string,
    processor: (new (options: {
      processorOptions?: unknown;
    }) => IWorkletProcessor) & {
      readonly parameterDescriptors: readonly IParamDescriptor[];
    },
  ): void;
}

type Parameters = Readonly<Record<string, Float32Array | undefined>>;

/**
 * Les deux processeurs. Messages reçus : « read » (rend la réduction depuis la
 * lecture d'avant : rien n'est posté tant que personne ne regarde) et « stop ».
 */
export function dynamicsWorkletMain(
  scope: IDynamicsScope,
  kernel: IDynamicsKernel,
  compressorName: string,
  limiterName: string,
): void {
  const count = (options: unknown, key: string, absent: number): number => {
    if (typeof options !== "object" || options === null) return absent;
    const v = new Map<string, unknown>(Object.entries(options)).get(key);
    return typeof v === "number" ? v : absent;
  };
  const first = (p: Parameters, key: string): number => p[key]?.[0] ?? 0;
  const describe = (
    values: Readonly<Record<string, number>>,
  ): IParamDescriptor[] =>
    Object.entries(values).map(([name, defaultValue]) => ({
      name,
      defaultValue,
      automationRate: "k-rate",
    }));

  class Dynamics extends scope.AudioWorkletProcessor {
    alive: boolean;
    constructor(read: () => number) {
      super();
      this.alive = true;
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port ; `addEventListener` demanderait `start()`
      this.port.onmessage = (e: MessageEvent<unknown>) => {
        // « stop » : `process` rend `false`, le nœud peut être libéré.
        if (e.data === "stop") this.alive = false;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        else if (e.data === "read") this.port.postMessage(read());
      };
    }
  }

  class Compressor extends Dynamics {
    core: ICompressor;
    static get parameterDescriptors(): readonly IParamDescriptor[] {
      return describe({
        threshold: 0,
        ratio: 1,
        knee: 0,
        attack: 0.01,
        release: 0.1,
        gain: 0,
      });
    }
    constructor(options: { processorOptions?: unknown }) {
      const o = options.processorOptions;
      const channels = count(o, "channels", 2);
      const core = kernel.createCompressor(
        scope.sampleRate,
        channels,
        count(o, "listen", channels),
      );
      super(() => core.takeReduction());
      this.core = core;
    }
    process(
      inputs: Float32Array[][],
      outputs: Float32Array[][],
      p: Parameters,
    ): boolean {
      const input = inputs[0] ?? [];
      // Débranché (contourné) et revenu au repos : rien à calculer.
      if (input.length > 0 || !this.core.idle)
        this.core.process(
          input,
          outputs[0] ?? [],
          first(p, "threshold"),
          first(p, "ratio"),
          first(p, "knee"),
          first(p, "attack"),
          first(p, "release"),
          first(p, "gain"),
        );
      return this.alive;
    }
  }

  class Limiter extends Dynamics {
    core: ILimiter;
    /** Ce qui reste à sortir de la ligne à retard, l'entrée débranchée. */
    left: number;
    static get parameterDescriptors(): readonly IParamDescriptor[] {
      return describe({ ceiling: 0, release: 0.1 });
    }
    constructor(options: { processorOptions?: unknown }) {
      const core = kernel.createLimiter(
        scope.sampleRate,
        count(options.processorOptions, "channels", 2),
      );
      super(() => core.takeReduction());
      this.core = core;
      this.left = 0;
    }
    process(
      inputs: Float32Array[][],
      outputs: Float32Array[][],
      p: Parameters,
    ): boolean {
      const input = inputs[0] ?? [];
      const output = outputs[0] ?? [];
      // Le retard, puis la relâche entière (dix constantes de temps).
      if (input.length > 0)
        this.left =
          this.core.delay * 4 +
          Math.ceil(10 * first(p, "release") * scope.sampleRate);
      else if (this.left <= 0) return this.alive;
      else this.left -= output[0]?.length ?? 128;
      this.core.process(
        input,
        output,
        first(p, "ceiling"),
        first(p, "release"),
      );
      return this.alive;
    }
  }

  scope.registerProcessor(compressorName, Compressor);
  scope.registerProcessor(limiterName, Limiter);
}

/** Le texte du module à charger par `audioWorklet.addModule()`. */
export function dynamicsWorkletSource(): string {
  return `(${dynamicsWorkletMain.toString()})(globalThis, (${dynamicsKernel.toString()})(), ${JSON.stringify(COMPRESSOR_PROCESSOR)}, ${JSON.stringify(LIMITER_PROCESSOR)});`;
}

/** Le calcul, pour le fil principal (retard annoncé, courbe dessinée) et pour les tests. */
export const DYNAMICS: IDynamicsKernel = dynamicsKernel();
