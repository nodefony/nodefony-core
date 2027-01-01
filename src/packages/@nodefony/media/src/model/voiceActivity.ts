/**
 * Détection de parole (VAD, « voice activity detection ») — dit si un signal
 * contient une VOIX, et non seulement du son.
 *
 * Tout le calcul tient dans UNE fonction close, {@link voiceActivityKernel} :
 * elle ne lit rien hors d'elle-même, si bien que son texte (`toString()`) est
 * envoyé tel quel au fil audio (`AudioWorklet`), et que le MÊME code est
 * éprouvé dans Node. N'y référencer aucun symbole du module (patron de
 * `loudness.ts`).
 *
 * Le critère : une voix PARLÉE est voisée — les cordes vocales vibrent, le
 * signal est PÉRIODIQUE à la hauteur de la voix (70 à 400 Hz). Un bruit ne
 * l'est pas, un silence n'a pas d'énergie. D'où deux mesures, toutes les
 * 20 ms, sur 40 ms de signal :
 *
 *  1. l'énergie dans la bande 200–1 500 Hz (le gros de la voix), en dB ;
 *  2. la périodicité : le maximum de l'autocorrélation NORMALISÉE pour un
 *     retard d'une période de voix (2,5 à 14 ms). 1 = parfaitement
 *     périodique, ~0 = bruit.
 *
 * Une trame est voisée si les deux passent leur seuil. L'état « parle »
 * s'allume après `onFrames` trames voisées de suite (un bruit ne fait pas
 * deux trames périodiques d'affilée), et tient `holdMs` après la dernière :
 * les consonnes sourdes (s, f, ch) et les respirations entre les mots ne
 * l'éteignent pas.
 *
 * Coût : le signal est filtré, puis décimé vers ~4 kHz ; l'autocorrélation
 * ne porte que sur 160 échantillons et 49 retards, une fois toutes les
 * 20 ms (≈ 6 400 multiplications, soit ~0,3 M par seconde).
 *
 * Limites assumées :
 *  - un instrument mélodique est périodique, lui aussi : une MUSIQUE est
 *    détectée comme une voix. La source qui commande un ducking est donc
 *    DÉSIGNÉE (une tranche `voice`), jamais déduite du signal ;
 *  - un chuchotement n'est pas voisé : il n'est pas détecté.
 */

export interface IVoiceActivityOptions {
  /** Énergie minimale dans la bande de la voix (dB, plein échelle). Défaut −50. */
  readonly thresholdDb?: number | undefined;
  /**
   * Périodicité minimale (autocorrélation normalisée, 0 à 1). Défaut 0,6 :
   * mesuré, un bruit rose n'atteint jamais 0,5 sur 60 s (maximum 0,48), la
   * voix de référence est à 0,72 en médiane.
   */
  readonly voicing?: number | undefined;
  /** Trames voisées de suite pour passer à « parle » (une trame = 20 ms). Défaut 2. */
  readonly onFrames?: number | undefined;
  /** Tenue de « parle » après la dernière trame voisée (ms). Défaut 400. */
  readonly holdMs?: number | undefined;
  /** Enveloppe de présence : montée de 0 à 1 quand la voix parle (ms). Défaut 150. */
  readonly attackMs?: number | undefined;
  /** Enveloppe de présence : descente de 1 à 0 quand elle se tait (ms). Défaut 800. */
  readonly releaseMs?: number | undefined;
}

/**
 * Un détecteur de parole : on lui donne les échantillons, il dit si une voix
 * parle. Ouvert par {@link IVoiceActivityKernel.createDetector}.
 */
export interface IVoiceActivityDetector {
  /**
   * Avale `frames` échantillons de chaque canal (mélangés en mono ;
   * `channels` vide = silence). Si `envelope` est donné, y écrit la présence
   * (0 à 1) échantillon par échantillon : une rampe, jamais un saut.
   */
  process(
    channels: ArrayLike<ArrayLike<number>>,
    frames: number,
    envelope?: Float32Array,
  ): void;
  /** La voix parle (après hystérésis). */
  readonly speaking: boolean;
  /** Changements d'état depuis la remise à zéro. */
  readonly transitions: number;
  /** Trames analysées (une toutes les 20 ms). */
  readonly analysed: number;
  /** Dernière périodicité mesurée (0 à 1). */
  readonly voicing: number;
  /** Dernière énergie mesurée dans la bande (dB). */
  readonly levelDb: number;
  /** Secondes avalées depuis la remise à zéro. */
  readonly seconds: number;
  /**
   * Change l'enveloppe et la tenue À CHAUD (`attackMs`, `releaseMs`,
   * `holdMs` ; un champ absent reprend sa valeur par défaut, les seuils
   * ne changent pas) : l'état — « parle », la présence en cours — est
   * gardé, rien ne repart de zéro.
   */
  configure(options: IVoiceActivityOptions): void;
  /** Repart de zéro : silence, présence à 0, compteurs remis à 0. */
  reset(): void;
}

/** Les réglages qu'on peut changer à chaud ({@link IVoiceActivityDetector.configure}). */
export type VoiceEnvelope = Pick<
  IVoiceActivityOptions,
  "attackMs" | "releaseMs" | "holdMs"
>;

/**
 * La détection de parole, sans rien d'extérieur : ce que rend {@link
 * voiceActivityKernel}.
 */
export interface IVoiceActivityKernel {
  /** Ouvre un détecteur pour un signal à `sampleRate` Hz. */
  createDetector(
    sampleRate: number,
    options?: IVoiceActivityOptions,
  ): IVoiceActivityDetector;
}

/**
 * Fabrique la détection de parole. Fonction CLOSE : son texte voyage vers le
 * fil audio. Pour détecter une voix dans un graphe, `createVoiceActivityTap` ;
 * ceci sert un calcul sans Web Audio.
 */
export function voiceActivityKernel(): IVoiceActivityKernel {
  /** Fréquence d'analyse visée après décimation (Hz). */
  const ANALYSIS_HZ = 4000;
  const LOW_HZ = 200;
  const HIGH_HZ = 1500;
  /** Fenêtre d'analyse (s) et pas (la moitié : recouvrement de 50 %). */
  const WINDOW_S = 0.04;
  /** Hauteurs de voix couvertes (Hz) : du grave masculin à l'aigu d'enfant. */
  const PITCH_MIN_HZ = 70;
  const PITCH_MAX_HZ = 400;

  interface IBiquad {
    b0: number;
    b1: number;
    b2: number;
    a1: number;
    a2: number;
    x1: number;
    x2: number;
    y1: number;
    y2: number;
  }

  /** Butterworth du 2ᵉ ordre (Q = 1/√2), passe-haut ou passe-bas (RBJ). */
  const butterworth = (
    kind: "lowpass" | "highpass",
    hz: number,
    sampleRate: number,
  ): IBiquad => {
    const w = (2 * Math.PI * hz) / sampleRate;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    const b1 = kind === "lowpass" ? 1 - cos : -(1 + cos);
    const b0 = kind === "lowpass" ? (1 - cos) / 2 : (1 + cos) / 2;
    return {
      b0: b0 / a0,
      b1: b1 / a0,
      b2: b0 / a0,
      a1: (-2 * cos) / a0,
      a2: (1 - alpha) / a0,
      x1: 0,
      x2: 0,
      y1: 0,
      y2: 0,
    };
  };

  /** −600 dB : plus rien d'audible ni de mesurable. */
  const settle = (v: number): number => (v > -1e-30 && v < 1e-30 ? 0 : v);

  const clear = (f: IBiquad): void => {
    f.x1 = 0;
    f.x2 = 0;
    f.y1 = 0;
    f.y2 = 0;
  };

  return {
    createDetector(sampleRate, options = {}) {
      const thresholdDb = options.thresholdDb ?? -50;
      const voicingMin = options.voicing ?? 0.6;
      const onFrames = Math.max(1, Math.round(options.onFrames ?? 2));
      // Pente de l'enveloppe par échantillon : linéaire, donc sans saut.
      let up = 0;
      let down = 0;
      let holdFrames = 0;

      const decimate = Math.max(1, Math.round(sampleRate / ANALYSIS_HZ));
      const rate = sampleRate / decimate;
      const size = Math.round(WINDOW_S * rate);
      const hop = Math.max(1, Math.floor(size / 2));
      const hopS = hop / rate;
      const lagMin = Math.max(1, Math.floor(rate / PITCH_MAX_HZ));
      const lagMax = Math.min(size - 2, Math.ceil(rate / PITCH_MIN_HZ));
      const setEnvelope = (o: IVoiceActivityOptions): void => {
        const attackS = Math.max(0.001, (o.attackMs ?? 150) / 1000);
        const releaseS = Math.max(0.001, (o.releaseMs ?? 800) / 1000);
        up = 1 / (attackS * sampleRate);
        down = 1 / (releaseS * sampleRate);
        holdFrames = Math.ceil((o.holdMs ?? 400) / 1000 / hopS);
      };
      setEnvelope(options);

      // Passe-haut (2ᵉ ordre) puis passe-bas (4ᵉ ordre) : la bande de la voix,
      // et l'anti-repliement de la décimation.
      const hp = butterworth("highpass", LOW_HZ, sampleRate);
      const lp1 = butterworth("lowpass", HIGH_HZ, sampleRate);
      const lp2 = butterworth("lowpass", HIGH_HZ, sampleRate);
      /** Canal absent : lu comme du silence. */
      const NONE: ArrayLike<number> = new Float32Array(0);

      const ring = new Float32Array(size);
      const frame = new Float32Array(size);
      // Sommes cumulées des carrés : l'énergie de chaque moitié décalée en O(1).
      const squares = new Float64Array(size + 1);
      let write = 0;
      let filled = 0;
      let sinceHop = 0;
      let phase = 0;

      let speaking = false;
      let transitions = 0;
      let analysed = 0;
      let run = 0;
      let quiet = 0;
      let voicing = 0;
      let levelDb = -Infinity;
      let samples = 0;
      let presence = 0;

      const analyse = (): void => {
        // La fenêtre, du plus ancien au plus récent.
        for (let i = 0; i < size; i++) frame[i] = ring[(write + i) % size] ?? 0;
        squares[0] = 0;
        for (let i = 0; i < size; i++) {
          const x = frame[i] ?? 0;
          squares[i + 1] = (squares[i] ?? 0) + x * x;
        }
        const total = squares[size] ?? 0;
        levelDb = total > 0 ? 10 * Math.log10(total / size) : -Infinity;
        let best = 0;
        if (levelDb > thresholdDb) {
          for (let lag = lagMin; lag <= lagMax; lag++) {
            let dot = 0;
            const n = size - lag;
            for (let i = 0; i < n; i++)
              dot += (frame[i] ?? 0) * (frame[i + lag] ?? 0);
            const head = squares[n] ?? 0;
            const tail = total - (squares[lag] ?? 0);
            const norm = Math.sqrt(head * tail);
            if (norm > 0) {
              const r = dot / norm;
              if (r > best) best = r;
            }
          }
        }
        voicing = best;
        analysed++;
        const voiced = levelDb > thresholdDb && best >= voicingMin;
        if (voiced) {
          run++;
          quiet = 0;
        } else {
          run = 0;
          quiet++;
        }
        if (!speaking && run >= onFrames) {
          speaking = true;
          transitions++;
        } else if (speaking && quiet >= holdFrames) {
          speaking = false;
          transitions++;
        }
      };

      return {
        process(channels, frames, envelope) {
          // Coefficients et états des trois biquads en variables locales le
          // temps du bloc : dans un objet, chaque état est un nombre en tas
          // relu et réécrit à chaque échantillon. Mêmes opérations dans le
          // même ordre : résultat identique au bit près (−36 % mesuré, V8).
          const count = channels.length;
          const c0 = (count > 0 ? channels[0] : undefined) ?? NONE;
          const c1 = (count > 1 ? channels[1] : undefined) ?? NONE;
          const hb0 = hp.b0,
            hb1 = hp.b1,
            hb2 = hp.b2,
            ha1 = hp.a1,
            ha2 = hp.a2;
          const ab0 = lp1.b0,
            ab1 = lp1.b1,
            ab2 = lp1.b2,
            aa1 = lp1.a1,
            aa2 = lp1.a2;
          const bb0 = lp2.b0,
            bb1 = lp2.b1,
            bb2 = lp2.b2,
            ba1 = lp2.a1,
            ba2 = lp2.a2;
          let hx1 = hp.x1,
            hx2 = hp.x2,
            hy1 = hp.y1,
            hy2 = hp.y2;
          let ax1 = lp1.x1,
            ax2 = lp1.x2,
            ay1 = lp1.y1,
            ay2 = lp1.y2;
          let bx1 = lp2.x1,
            bx2 = lp2.x2,
            by1 = lp2.y1,
            by2 = lp2.y2;
          let ph = phase;
          let pres = presence;
          for (let i = 0; i < frames; i++) {
            let x = 0;
            if (count === 1) x = c0[i] ?? 0;
            else if (count === 2) x = ((c0[i] ?? 0) + (c1[i] ?? 0)) / 2;
            else if (count > 2) {
              // `?.` exigé sous les options du paquet de destination
              // (noUncheckedIndexedAccess, clientMediaIsomorphic) ; l'application
              // compile sans elles et le juge superflu.
              // oxlint-disable-next-line typescript/no-unnecessary-condition
              for (let c = 0; c < count; c++) x += channels[c]?.[i] ?? 0;
              x /= count;
            }
            const h = hb0 * x + hb1 * hx1 + hb2 * hx2 - ha1 * hy1 - ha2 * hy2;
            hx2 = hx1;
            hx1 = x;
            hy2 = hy1;
            hy1 = h;
            const p = ab0 * h + ab1 * ax1 + ab2 * ax2 - aa1 * ay1 - aa2 * ay2;
            ax2 = ax1;
            ax1 = h;
            ay2 = ay1;
            ay1 = p;
            const y = bb0 * p + bb1 * bx1 + bb2 * bx2 - ba1 * by1 - ba2 * by2;
            bx2 = bx1;
            bx1 = p;
            by2 = by1;
            by1 = y;
            if (++ph >= decimate) {
              ph = 0;
              ring[write] = y;
              write = (write + 1) % size;
              if (filled < size) filled++;
              if (++sinceHop >= hop && filled === size) {
                sinceHop = 0;
                analyse();
              }
            }
            if (envelope !== undefined) {
              pres = speaking
                ? Math.min(1, pres + up)
                : Math.max(0, pres - down);
              envelope[i] = pres;
            }
          }
          // Sur un silence, les états s'éteignent jusqu'aux nombres
          // dénormalisés, lents à calculer : remis à zéro bien avant.
          hp.x1 = settle(hx1);
          hp.x2 = settle(hx2);
          hp.y1 = settle(hy1);
          hp.y2 = settle(hy2);
          lp1.x1 = settle(ax1);
          lp1.x2 = settle(ax2);
          lp1.y1 = settle(ay1);
          lp1.y2 = settle(ay2);
          lp2.x1 = settle(bx1);
          lp2.x2 = settle(bx2);
          lp2.y1 = settle(by1);
          lp2.y2 = settle(by2);
          phase = ph;
          presence = pres;
          samples += frames;
        },
        get speaking() {
          return speaking;
        },
        get transitions() {
          return transitions;
        },
        get analysed() {
          return analysed;
        },
        get voicing() {
          return voicing;
        },
        get levelDb() {
          return levelDb;
        },
        get seconds() {
          return samples / sampleRate;
        },
        configure(o) {
          setEnvelope(o);
        },
        reset() {
          clear(hp);
          clear(lp1);
          clear(lp2);
          ring.fill(0);
          write = 0;
          filled = 0;
          sinceHop = 0;
          phase = 0;
          speaking = false;
          transitions = 0;
          analysed = 0;
          run = 0;
          quiet = 0;
          voicing = 0;
          levelDb = -Infinity;
          samples = 0;
          presence = 0;
        },
      };
    },
  };
}
