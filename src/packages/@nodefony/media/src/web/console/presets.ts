/**
 * Préréglages de la tranche TV et réglages retenus. Aucun DOM : testé dans Node.
 *
 * ⚠ Les valeurs des effets sont des choix d'ingénieur, réglés à la MESURE
 * (courbes vérifiées hors temps réel), pas à l'oreille : à ajuster à l'écoute.
 */
import type { ILoudness } from "../../model/types";
import { TARGET_LUFS } from "../../model/loudness";
import { clampDb } from "../../model/units";

/**
 * Le gain le plus bas du réglage de volume d'un lecteur, en dB (plus bas :
 * coupé, `-Infinity`).
 */
export const GAIN_MIN_DB = -24;
/** Le gain le plus haut du réglage de volume d'un lecteur, en dB. */
export const GAIN_MAX_DB = 6;
/** Le pas du réglage de volume d'un lecteur, en dB. */
export const GAIN_STEP_DB = 1;

/** Les réglages d'un `DynamicsCompressorNode`, et sa correction de niveau. */
export interface ICompressorPreset {
  /** Seuil, en dB. */
  readonly threshold: number;
  /** Largeur du coude, en dB. */
  readonly knee: number;
  /** Taux : dB d'entrée par dB de sortie au-dessus du seuil. */
  readonly ratio: number;
  /** Attaque, en s. */
  readonly attack: number;
  /** Retour, en s. */
  readonly release: number;
  /**
   * Correction après le compresseur, en dB. Le `DynamicsCompressorNode`
   * applique SON gain de rattrapage, non réglable (Web Audio API §1.19.4,
   * « makeup gain ») : cette valeur ramène les passages forts sous leur
   * niveau d'origine.
   */
  readonly trimDb: number;
}

/**
 * Mode nuit : forte réduction de dynamique, attaque rapide, relâchement lent.
 *
 * Courbe mesurée (Chrome 158, sinus 1 kHz, régime établi, `trimDb` compris) :
 * −50 → −47 dBFS, −30 → −27, −20 → −20,3, −10 → −18,1, 0 → −16,8. Un programme
 * courant (≈ −20 dBFS) garde son niveau ; ce qui est faible monte de 3 dB, ce
 * qui est fort perd jusqu'à 17 dB : 50 dB d'écart en entrée, 30 en sortie.
 */
export const NIGHT_MODE: Readonly<ICompressorPreset> = Object.freeze({
  // Durci après écoute (casque DT 770 : aucune différence audible) :
  // le son télé est déjà compressé, il faut un vrai écrasement pour l'entendre.
  threshold: -42,
  knee: 6,
  ratio: 12,
  attack: 0.002,
  release: 0.25,
  trimDb: 0,
});

/** Les réglages de l'effet dialogue : le centre monte, les côtés baissent. */
export interface IDialoguePreset {
  /** Gain du CENTRE (M = ½(G + D)), où la diffusion stéréo place les voix. */
  readonly midDb: number;
  /** Gain des CÔTÉS (S = ½(G − D)) : ambiance, musique large. */
  readonly sideDb: number;
  /** Bosse de présence sur le centre seul (consonnes) : fréquence, Q, gain. */
  readonly presenceHz: number;
  /** Facteur de qualité de la bosse de présence. */
  readonly presenceQ: number;
  /** Gain de la bosse de présence, en dB. */
  readonly presenceDb: number;
  /** Correction au fader : la bosse ne doit pas faire écrêter. */
  readonly trimDb: number;
}

/**
 * Dialogue renforcé : matrice M/S (le centre monte, les côtés baissent) et
 * bosse de présence sur le centre. Tout y est un GAIN mené en rampe : éteint,
 * la tranche est l'identité.
 */
export const DIALOGUE: Readonly<IDialoguePreset> = Object.freeze({
  // Durci après écoute : +2/−4 dB ne s'entendait pas.
  midDb: 4,
  sideDb: -12,
  presenceHz: 2500,
  presenceQ: 1,
  presenceDb: 8,
  trimDb: -6,
});

/** Coupe-bas : passe-haut du 2ᵉ ordre (12 dB/octave), Butterworth. */
export const LOW_CUT = Object.freeze({ hz: 180, q: Math.SQRT1_2 });

/** Les réglages de l'égalisation d'intensité entre programmes. */
export interface INormalizerPreset {
  /** Intensité visée, en LUFS. */
  readonly targetLufs: number;
  /** Correction la plus forte vers le haut, en dB (> 0). */
  readonly maxBoostDb: number;
  /** Correction la plus forte vers le bas, en dB (< 0). */
  readonly maxCutDb: number;
  /** La correction ne pousse jamais la crête mesurée au-delà, en dBFS. */
  readonly ceilingDbfs: number;
  /** Blocs de 100 ms à attendre avant de corriger (3 s : une « short-term » pleine). */
  readonly minBlocks: number;
  /** En deçà de cet écart, on ne touche à rien (pas de pompage). */
  readonly stepDb: number;
  /** Constante de temps de la correction, en s : lente, inaudible. */
  readonly tauS: number;
}

/**
 * L'égalisation d'intensité de la lib : vers −23 LUFS, de −12 à +9 dB, crête à
 * −1 dBFS au plus.
 */
export const NORMALIZER: Readonly<INormalizerPreset> = Object.freeze({
  targetLufs: TARGET_LUFS,
  maxBoostDb: 9,
  maxCutDb: -12,
  ceilingDbfs: -1,
  minBlocks: 30,
  stepDb: 0.5,
  tauS: 0.6,
});

/**
 * Correction d'intensité à appliquer, en dB, pour amener le programme mesuré
 * à la cible. Bornée, et plafonnée par la crête observée : remonter une chaîne
 * faible ne doit jamais la faire écrêter (il n'y a pas de limiteur derrière).
 *
 * @param current - la correction en place : rendue telle quelle tant que la
 *   mesure est trop courte ou que l'écart est sous `stepDb`
 */
export function normalizerGain(
  reading: ILoudness,
  blocks: number,
  current: number,
  preset: INormalizerPreset = NORMALIZER,
): number {
  if (blocks < preset.minBlocks || !Number.isFinite(reading.integrated))
    return current;
  const headroom = Number.isFinite(reading.maxPeak)
    ? preset.ceilingDbfs - reading.maxPeak
    : preset.maxBoostDb;
  const ceiling = Math.max(0, Math.min(preset.maxBoostDb, headroom));
  const wanted = Math.min(
    ceiling,
    Math.max(preset.maxCutDb, preset.targetLufs - reading.integrated),
  );
  const rounded = Math.round(wanted * 10) / 10;
  return Math.abs(rounded - current) < preset.stepDb ? current : rounded;
}

/** Les réglages de la tranche — ce qui se retient d'une visite à l'autre. */
export interface IStripSettings {
  /** Voix en avant ({@link IDialoguePreset}). */
  dialogue: boolean;
  /** Mode nuit : la dynamique est réduite. */
  night: boolean;
  /** Coupe-bas. */
  lowCut: boolean;
  /** Les deux côtés sommés. */
  mono: boolean;
  /** Égalisation d'intensité entre programmes. */
  normalize: boolean;
  /** Fader, en dB ; `-Infinity` = coupé. */
  gainDb: number;
}

/**
 * Les réglages qui ne changent rien au son : le point de départ, et le bouton «
 * tout remettre ».
 */
export const NEUTRAL_SETTINGS: Readonly<IStripSettings> = Object.freeze({
  dialogue: false,
  night: false,
  lowCut: false,
  mono: false,
  normalize: false,
  gainDb: 0,
});

/**
 * Borne un gain de lecteur, en dB, entre {@link GAIN_MIN_DB} et {@link
 * GAIN_MAX_DB} ; `-Infinity` (coupé) reste permis, tout autre non-fini rend 0.
 */
export const clampGainDb = (db: number): number =>
  clampDb(db, GAIN_MIN_DB, GAIN_MAX_DB);

const flag = (raw: object, key: string): boolean =>
  Reflect.get(raw, key) === true;

/** Réglages relus d'un stockage : tout ce qui est douteux retombe au neutre. */
export function sanitizeSettings(raw: unknown): IStripSettings {
  if (typeof raw !== "object" || raw === null) return { ...NEUTRAL_SETTINGS };
  const db = "gainDb" in raw && typeof raw.gainDb === "number" ? raw.gainDb : 0;
  return {
    dialogue: flag(raw, "dialogue"),
    night: flag(raw, "night"),
    lowCut: flag(raw, "lowCut"),
    mono: flag(raw, "mono"),
    normalize: flag(raw, "normalize"),
    gainDb: clampGainDb(db),
  };
}

/** Rien n'est demandé : le son peut rester hors de Web Audio. */
export function isNeutral(s: IStripSettings): boolean {
  return (
    !s.dialogue &&
    !s.night &&
    !s.lowCut &&
    !s.mono &&
    !s.normalize &&
    s.gainDb === 0
  );
}
