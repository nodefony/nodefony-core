/**
 * Intensité perçue (LUFS) — UIT-R BS.1770-4 (filtre K, carré moyen, portes) et
 * EBU Tech 3341 (fenêtres « momentary » 400 ms et « short-term » 3 s).
 *
 * Tout le calcul tient dans UNE fonction close, {@link loudnessKernel} : elle
 * ne lit rien hors d'elle-même, si bien que son texte (`toString()`) est
 * envoyé tel quel au fil audio (`AudioWorklet`), et que le MÊME code est
 * éprouvé ici dans Node. N'y référencer aucun symbole du module.
 *
 * Écarts assumés avec la norme :
 *  - l'intégrée range les blocs de 400 ms dans un histogramme au pas de
 *    0,1 LU (mémoire bornée pour une TV allumée des heures, comme le mode
 *    « histogram » de libebur128). Chaque case garde la SOMME de ses
 *    énergies : la moyenne est exacte, seule la porte relative est arrondie
 *    à sa case (elle laisse passer des blocs jusqu'à 0,1 LU sous le seuil) ;
 *  - `maxPeak` est une crête d'ÉCHANTILLON, pas la crête vraie (« true peak »,
 *    annexe 2 de BS.1770, suréchantillonnage ×4) ;
 *  - au-delà de 48 kHz, pas de coupure à 24 kHz avant la mesure (demandée par
 *    BS.1770-6 ; jusqu'à 48 kHz, la -6 ne change rien au calcul) ;
 *  - avant 3 s de signal, `shortTerm` porte sur ce qui existe (≥ 400 ms).
 */

export interface IBiquadCoefficients {
  /** Numérateur, échantillon courant. */
  readonly b0: number;
  /** Numérateur, un échantillon avant. */
  readonly b1: number;
  /** Numérateur, deux échantillons avant. */
  readonly b2: number;
  /** Dénominateur, une sortie avant (retranché). */
  readonly a1: number;
  /** Dénominateur, deux sorties avant (retranché). */
  readonly a2: number;
}

/** Le filtre K de l'UIT-R BS.1770-4 : deux étages en série. */
export interface IKWeighting {
  /** Étage 1 : plateau des aigus (effet acoustique de la tête). */
  readonly shelf: IBiquadCoefficients;
  /** Étage 2 : passe-haut (courbe B révisée, « RLB »). */
  readonly highpass: IBiquadCoefficients;
}

/**
 * Un mesureur d'intensité : on lui donne les échantillons, il rend des LUFS
 * (`-Infinity` : rien à mesurer). Aucune allocation après sa création.
 */
export interface ILoudnessMeter {
  /**
   * Avale `frames` échantillons de chaque canal, chacun à son poids (1 par
   * défaut : gauche, droite). `channels` vide = silence.
   */
  process(channels: ArrayLike<ArrayLike<number>>, frames: number): void;
  /** Blocs de 100 ms terminés depuis la remise à zéro (un relevé par bloc). */
  readonly blocks: number;
  /** Sur les 400 dernières ms, en LUFS ; `-Infinity` avant 400 ms de signal. */
  readonly momentary: number;
  /**
   * Sur les 3 dernières secondes, en LUFS ; avant 3 s, sur ce qui existe (au
   * moins 400 ms).
   */
  readonly shortTerm: number;
  /**
   * Depuis la remise à zéro, portes comprises, en LUFS ; `-Infinity` tant que
   * rien ne dépasse −70 LUFS.
   */
  readonly integrated: number;
  /** Crête d'échantillon depuis la remise à zéro, en dBFS. */
  readonly maxPeak: number;
  /**
   * Tout repart de zéro, filtres compris : à appeler quand le programme change.
   */
  reset(): void;
}

/**
 * Le calcul d'intensité, sans rien d'extérieur : ce que rend {@link
 * loudnessKernel}.
 */
export interface ILoudnessKernel {
  /**
   * Les coefficients du filtre K à `sampleRate` Hz ; à 48 kHz, ceux de la
   * norme.
   */
  kWeighting(sampleRate: number): IKWeighting;
  /**
   * Ouvre un mesureur pour `channelCount` canaux à `sampleRate` Hz.
   *
   * @param weights - poids de chaque canal (ITU-R BS.1770-4 : 1,41 pour un
   * surround, 0 pour le LFE) ; absent, tous à 1.
   */
  createMeter(
    sampleRate: number,
    channelCount: number,
    weights?: ArrayLike<number>,
  ): ILoudnessMeter;
}

/**
 * Fabrique le calcul d'intensité. Fonction CLOSE : son texte voyage vers le fil
 * audio. Dans la page, un serveur ou un test, prendre {@link LOUDNESS}, déjà
 * fabriqué ; dans un graphe, `createLoudnessTap`.
 */
export function loudnessKernel(): ILoudnessKernel {
  /** Blocs de 100 ms : pas des portes (recouvrement de 75 % des blocs de 400 ms). */
  const STEP_S = 0.1;
  const MOMENTARY_STEPS = 4;
  const SHORT_STEPS = 30;
  const ABSOLUTE_GATE = -70;
  const RELATIVE_GATE = -10;
  const OFFSET = -0.691;
  /** Histogramme de l'intégrée : −70 … +5 LUFS, pas de 0,1 LU. */
  const BIN_PER_LU = 10;
  const BINS = 750;

  /**
   * Coefficients du filtre K à une fréquence d'échantillonnage quelconque.
   * BS.1770 ne les donne qu'à 48 kHz ; ils sont recalculés depuis les
   * paramètres analogiques (fréquence, gain, Q) qui redonnent, à 48 kHz, les
   * valeurs de la norme (tableaux 1 et 2).
   *
   * Limite au-delà de 48 kHz : BS.1770-6 (12/2026, annexe 1, pièce jointe 2)
   * demande de convertir à 48 kHz ou de couper au-dessus de 24 kHz avant la
   * mesure. Ce passe-bas n'est pas fait : à 96 kHz, l'énergie inaudible compte.
   */
  const kWeighting = (sampleRate: number) => {
    const f1 = 1681.974450955533;
    const gain = 3.999843853973347;
    const q1 = 0.7071752369554196;
    const k1 = Math.tan((Math.PI * f1) / sampleRate);
    const vh = Math.pow(10, gain / 20);
    const vb = Math.pow(vh, 0.4996667741545416);
    const d1 = 1 + k1 / q1 + k1 * k1;
    const shelf = {
      b0: (vh + (vb * k1) / q1 + k1 * k1) / d1,
      b1: (2 * (k1 * k1 - vh)) / d1,
      b2: (vh - (vb * k1) / q1 + k1 * k1) / d1,
      a1: (2 * (k1 * k1 - 1)) / d1,
      a2: (1 - k1 / q1 + k1 * k1) / d1,
    };
    const f2 = 38.13547087602444;
    const q2 = 0.5003270373238773;
    const k2 = Math.tan((Math.PI * f2) / sampleRate);
    const d2 = 1 + k2 / q2 + k2 * k2;
    // Numérateur [1, −2, 1] non normalisé, comme dans la norme.
    const highpass = {
      b0: 1,
      b1: -2,
      b2: 1,
      a1: (2 * (k2 * k2 - 1)) / d2,
      a2: (1 - k2 / q2 + k2 * k2) / d2,
    };
    return { shelf, highpass };
  };

  const lufs = (meanSquare: number) =>
    meanSquare > 0 ? OFFSET + 10 * Math.log10(meanSquare) : -Infinity;

  const createMeter = (
    sampleRate: number,
    channelCount: number,
    weights?: ArrayLike<number>,
  ) => {
    const { shelf, highpass } = kWeighting(sampleRate);
    // Les poids résolus une fois, un par canal : un tableau trop court
    // laisse les canaux suivants à 1, un trop long est coupé.
    const weight = new Float64Array(channelCount).fill(1);
    if (weights !== undefined)
      for (let c = 0; c < channelCount && c < weights.length; c++)
        weight[c] = weights[c] ?? 1;
    const stepFrames = Math.round(sampleRate * STEP_S);
    // État des deux étages (forme directe II transposée), 4 valeurs par canal.
    const z = new Float64Array(channelCount * 4);
    /** Énergie (somme des carrés moyens des canaux) des 30 derniers blocs de 100 ms. */
    const ring = new Float64Array(SHORT_STEPS);
    const histogram = new Uint32Array(BINS);
    /** Somme des énergies rangées dans chaque case : la moyenne reste exacte. */
    const binEnergy = new Float64Array(BINS);

    /** Tient lieu d'un canal absent : il se lit comme du silence. */
    const none: ArrayLike<number> = new Float32Array(0);

    let filled = 0; // échantillons dans le bloc en cours
    let sum = 0; // somme des carrés du bloc en cours, tous canaux
    let steps = 0; // blocs de 100 ms terminés
    let head = 0; // prochaine case de l'anneau
    let peak = 0;
    let integratedCache = -Infinity;
    let dirty = false;

    const mean = (count: number) => {
      const n = Math.min(count, steps, SHORT_STEPS);
      if (n === 0) return 0;
      let total = 0;
      for (let i = 1; i <= n; i++)
        total += ring[(head - i + SHORT_STEPS) % SHORT_STEPS] ?? 0;
      return total / n;
    };

    const closeStep = () => {
      ring[head] = sum / stepFrames;
      head = (head + 1) % SHORT_STEPS;
      steps++;
      sum = 0;
      filled = 0;
      if (steps < MOMENTARY_STEPS) return;
      // Un bloc de 400 ms toutes les 100 ms : porte absolue, puis histogramme.
      const block = mean(MOMENTARY_STEPS);
      const l = lufs(block);
      if (l <= ABSOLUTE_GATE) return;
      const bin = Math.min(
        BINS - 1,
        Math.floor((l - ABSOLUTE_GATE) * BIN_PER_LU),
      );
      histogram[bin] = (histogram[bin] ?? 0) + 1;
      binEnergy[bin] = (binEnergy[bin] ?? 0) + block;
      dirty = true;
    };

    const integrate = () => {
      let count = 0;
      let total = 0;
      for (let i = 0; i < BINS; i++) {
        count += histogram[i] ?? 0;
        total += binEnergy[i] ?? 0;
      }
      if (count === 0) return -Infinity;
      // Porte relative : 10 LU sous l'intensité des blocs passés par la porte absolue.
      const gate = lufs(total / count) + RELATIVE_GATE;
      const from = Math.max(0, Math.floor((gate - ABSOLUTE_GATE) * BIN_PER_LU));
      count = 0;
      total = 0;
      for (let i = from; i < BINS; i++) {
        count += histogram[i] ?? 0;
        total += binEnergy[i] ?? 0;
      }
      return count === 0 ? -Infinity : lufs(total / count);
    };

    return {
      process(channels: ArrayLike<ArrayLike<number>>, frames: number) {
        const active = Math.min(channels.length, channelCount);
        let at = 0;
        while (at < frames) {
          const run = Math.min(frames - at, stepFrames - filled);
          for (let c = 0; c < active; c++) {
            const x = channels[c] ?? none;
            const o = c * 4;
            let s1 = z[o] ?? 0;
            let s2 = z[o + 1] ?? 0;
            let s3 = z[o + 2] ?? 0;
            let s4 = z[o + 3] ?? 0;
            let acc = 0;
            for (let i = at; i < at + run; i++) {
              const v = x[i] ?? 0;
              const a = Math.abs(v); // sans branchement (−19 % mesuré)
              if (a > peak) peak = a;
              const y = shelf.b0 * v + s1;
              s1 = shelf.b1 * v - shelf.a1 * y + s2;
              s2 = shelf.b2 * v - shelf.a2 * y;
              const w = highpass.b0 * y + s3;
              s3 = highpass.b1 * y - highpass.a1 * w + s4;
              s4 = highpass.b2 * y - highpass.a2 * w;
              acc += w * w;
            }
            // Un état dénormalisé ralentit le calcul flottant : on le remet à zéro.
            z[o] = s1 > -1e-30 && s1 < 1e-30 ? 0 : s1;
            z[o + 1] = s2 > -1e-30 && s2 < 1e-30 ? 0 : s2;
            z[o + 2] = s3 > -1e-30 && s3 < 1e-30 ? 0 : s3;
            z[o + 3] = s4 > -1e-30 && s4 < 1e-30 ? 0 : s4;
            // Poids 1 : `acc × 1` est exact, la stéréo ne change pas d'un bit.
            sum += acc * (weight[c] ?? 1);
          }
          filled += run;
          at += run;
          if (filled >= stepFrames) closeStep();
        }
      },
      get blocks() {
        return steps;
      },
      get momentary() {
        return steps < MOMENTARY_STEPS
          ? -Infinity
          : lufs(mean(MOMENTARY_STEPS));
      },
      get shortTerm() {
        return steps < MOMENTARY_STEPS ? -Infinity : lufs(mean(SHORT_STEPS));
      },
      get integrated() {
        if (dirty) {
          integratedCache = integrate();
          dirty = false;
        }
        return integratedCache;
      },
      get maxPeak() {
        return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
      },
      reset() {
        z.fill(0);
        ring.fill(0);
        histogram.fill(0);
        binEnergy.fill(0);
        filled = 0;
        sum = 0;
        steps = 0;
        head = 0;
        peak = 0;
        integratedCache = -Infinity;
        dirty = false;
      },
    };
  };

  return { kWeighting, createMeter };
}

/** Le calcul, pour le fil principal et pour les tests. */
export const LOUDNESS: ILoudnessKernel = loudnessKernel();

/** Cible de programme de l'EBU R 128 (et de la délibération CSA 2011-29 pour la TV française). */
export const TARGET_LUFS = -23;
