/**
 * Le son d'alignement (ADR `0034-media-contrat.md`, D19) : un tampon calculé une
 * fois, à lire EN BOUCLE (`AudioBufferSourceNode`, `loop`) — la phase est
 * continue d'un tour à l'autre, aucun calcul par bloc sur le fil audio.
 *
 * - mono : 1 kHz continu (UER R 49, Table 1) ;
 * - stéréo : 1 kHz cohérent et en phase, la GAUCHE coupée 0,25 s toutes les
 *   3 s (UER R 49, Table 2, notes 2 et 3), en fin de période (Tech 3304,
 *   Figure 1) ;
 * - 5.1 : BLITS (UER Tech 3304 §4.1) par défaut, ou la séquence multicanal ;
 * - 7.1 : la séquence multicanal de l'UER (Tech 3304 §4.2).
 *
 * Le niveau est une CRÊTE, comme le définissent les normes : 1/8 de la pleine
 * échelle (UER R 68, Table 1 et note 2 : −18,06 dBFS) par défaut, ou 1/10
 * (SMPTE RP 155 §2.1 : −20 dBFS). Toutes les coupures tombent sur un passage
 * par zéro : elles sont à des multiples de 0,1 s, où chaque fréquence employée
 * a fait un nombre entier de demi-périodes, la phase comptée depuis le début.
 */
import { SPEAKER_LAYOUTS } from "../model/spatial";
import type { ISpeaker, SpeakerLayoutName } from "../model/spatial";
import { GenerateError } from "./errors";

/** Niveau d'alignement de l'UER, en crête : 1:8 (R 68, Table 1, note 2). */
export const EBU_R68_CREST = 1 / 8;
/** Niveau de référence de la SMPTE, en crête : 0CCD sur 16 bits (RP 155 §2.1). */
export const SMPTE_RP155_CREST = 0.1;

/** Réglages du son d'alignement. */
export interface ILineupOptions {
  /** Fréquence d'échantillonnage du contexte audio, Hz. */
  readonly sampleRate: number;
  /** Les voies : `stereo` par défaut. */
  readonly channels?: "mono" | "stereo" | SpeakerLayoutName | undefined;
  /** En 5.1 : `blits` (défaut, Tech 3304 §4.1 : « recommandé ») ou `ebu` (§4.2). Le 7.1 n'a que `ebu`. */
  readonly sequence?: "blits" | "ebu" | undefined;
  /** Crête, en fraction de la pleine échelle : {@link EBU_R68_CREST} par défaut. */
  readonly crest?: number | undefined;
}

/** Un tampon à lire en boucle : une voie par canal, dans l'ordre de la lib (D14). */
export interface ILineup {
  /** En Hz, celle demandée. */
  readonly sampleRate: number;
  /** Durée d'un tour, s. */
  readonly seconds: number;
  /** À copier dans un `AudioBuffer` (`copyToChannel`). */
  readonly channels: readonly Float32Array<ArrayBuffer>[];
  /** Le niveau d'alignement, en crête (fraction de la pleine échelle) : à DÉCLARER avec le signal (UIT-R BS.1726, recommande 1). */
  readonly crest: number;
}

/** Écrit un sinus `f` de crête `a` de `t0` à `t1` (s), la phase comptée depuis 0. */
const tone = (
  out: Float32Array,
  rate: number,
  f: number,
  a: number,
  t0: number,
  t1: number,
): void => {
  const n1 = Math.min(out.length, Math.round(t1 * rate));
  for (let n = Math.round(t0 * rate); n < n1; n++)
    // (n·f) mod rate : l'argument reste petit, la phase exacte sur des heures.
    out[n] = a * Math.sin((2 * Math.PI * ((n * f) % rate)) / rate);
};

/** Une voie d'une disposition et ses échantillons. */
interface IVoice {
  readonly speaker: ISpeaker;
  readonly data: Float32Array<ArrayBuffer>;
}

/**
 * Le signal d'alignement. Lève {@link GenerateError} `option` : fréquence
 * d'échantillonnage ou crête hors bornes, BLITS hors 5.1.
 */
export function lineup(options: ILineupOptions): ILineup {
  const rate = options.sampleRate;
  const a = options.crest ?? EBU_R68_CREST;
  const layout = options.channels ?? "stereo";
  if (
    !(Number.isInteger(rate) && rate >= 8000) ||
    !(a > 0 && a <= 1) ||
    (options.sequence === "blits" && layout !== "5.1")
  )
    throw new GenerateError(
      "option",
      "alignement : réglage hors de ses bornes",
    );
  const samples = (seconds: number): Float32Array<ArrayBuffer> =>
    new Float32Array(Math.round(seconds * rate));

  if (layout === "mono") {
    // R 49, Table 1 : 1 000 Hz continu ; une seconde = mille périodes.
    const m = samples(1);
    tone(m, rate, 1000, a, 0, 1);
    return { sampleRate: rate, seconds: 1, channels: [m], crest: a };
  }
  if (layout === "stereo") {
    const l = samples(3);
    const r = samples(3);
    tone(l, rate, 1000, a, 0, 2.75);
    tone(r, rate, 1000, a, 0, 3);
    return { sampleRate: rate, seconds: 3, channels: [l, r], crest: a };
  }

  // Les tables de la lib (D14) sont rangées par canal : la voie i est le canal i.
  const speakers = SPEAKER_LAYOUTS[layout];
  const voices = (seconds: number): IVoice[] =>
    speakers.map((speaker) => ({ speaker, data: samples(seconds) }));
  const done = (list: readonly IVoice[], seconds: number): ILineup => ({
    sampleRate: rate,
    seconds,
    channels: list.map((v) => v.data),
    crest: a,
  });

  if (layout === "5.1" && options.sequence !== "ebu") {
    // BLITS, Tech 3304 §4.1 : 13,4 s.
    const list = voices(13.4);
    const put = (
      label: string,
      f: number,
      level: number,
      t0: number,
      t1: number,
    ): void => {
      const v = list.find((x) => x.speaker.label === label);
      if (v !== undefined) tone(v.data, rate, f, level, t0, t1);
    };
    // §1, 0 à 4,8 s : une salve de 600 ms par voie, 200 ms entre deux, dans
    // l'ordre L, R, C, LFE, Ls, Rs (Figure 2), à −18 dBFS.
    const idents: readonly (readonly [string, number])[] = [
      ["L", 880],
      ["R", 880],
      ["C", 1320],
      ["LFE", 82.5],
      ["SL", 660],
      ["SR", 660],
    ];
    idents.forEach(([label, f], i) => {
      put(label, f, a, 0.8 * i, 0.8 * i + 0.6);
    });
    // §2, 4,8 à 10,2 s : 1 kHz ; R continu 5,1 s ; L coupé à 1 s pendant
    // 300 ms, puis trois fois 300 ms de son, 300 ms de coupure, puis 2 s.
    put("R", 1000, a, 4.8, 9.9);
    for (const [t0, t1] of [
      [0, 1],
      [1.3, 1.6],
      [1.9, 2.2],
      [2.5, 2.8],
      [3.1, 5.1],
    ] as const)
      put("L", 1000, a, 4.8 + t0, 4.8 + t1);
    // §3, 10,2 à 13,4 s : 2 kHz en phase sur toutes les voies, 3 s, à
    // −24 dBFS — 6 dB sous l'alignement [A : la norme dit −24 dBFS, pour un
    // alignement à −18].
    const low = a * 10 ** (-6 / 20);
    for (const v of list) tone(v.data, rate, 2000, low, 10.2, 13.2);
    return done(list, 13.4);
  }

  // La séquence multicanal de l'UER, Tech 3304 §4.2 (Figure 3) : 3 s de
  // 1 kHz cohérent sur toutes les voies principales, 0,5 s de silence, puis
  // chacune seule 0,5 s, 0,5 s entre deux, dans l'ordre HORAIRE depuis
  // l'avant gauche, puis 1 s de silence : l'identification dure N + 1 s
  // (6 s en 5.1, 8 s en 7.1, note 1). LFE : 80 Hz continu.
  const left = speakers.find((s) => s.label === "L")?.azimuth ?? -30;
  const clockwise = (s: ISpeaker): number => (s.azimuth - left + 360) % 360;
  const seconds = 3 + speakers.filter((s) => s.lfe !== true).length + 1;
  const list = voices(seconds);
  const mains = list.filter((v) => v.speaker.lfe !== true);
  // ES2022 (lib du paquet) : pas de `toSorted` ; `mains` est une copie.
  mains.sort((p, q) => clockwise(p.speaker) - clockwise(q.speaker));
  mains.forEach((v, i) => {
    tone(v.data, rate, 1000, a, 0, 3);
    tone(v.data, rate, 1000, a, 3.5 + i, 4 + i);
  });
  for (const v of list)
    if (v.speaker.lfe === true) tone(v.data, rate, 80, a, 0, seconds);
  return done(list, seconds);
}

/** Durée de l'amorce (s) : 8 s d'appel puis 2 s de noir et de silence (UER R 49, Table 2). */
export const LEADER_S = 10;
/** Le flash et le blip, comptés avant le 0 (s) : là où commencent les 2 s de noir (UER R 37 : flash + blip). */
export const LEADER_FLASH_S = 2;
/** Le dernier chiffre montré par l'amorce ; le flash prend la place du « 2 ». */
export const LEADER_LAST_DIGIT = 3;

/** Réglages du blip d'une amorce. */
export interface IBlipOptions {
  /** Fréquence d'échantillonnage du contexte audio, Hz. */
  readonly sampleRate: number;
  /** Cadence de l'image, i/s : le blip dure UNE image. 25 par défaut. */
  readonly fps?: number | undefined;
  /** Crête, en fraction de la pleine échelle : {@link EBU_R68_CREST} par défaut. */
  readonly crest?: number | undefined;
}

/**
 * Le blip de l'amorce : 1 kHz pendant une image, la phase à 0 au premier
 * échantillon — à poser, à l'échantillon, sur le début de la case du flash.
 * À 25 et 50 i/s il fait un nombre entier de périodes et finit sur un zéro ;
 * à une autre cadence il est coupé net [A]. Lève {@link GenerateError} `option`.
 */
export function blip(options: IBlipOptions): Float32Array<ArrayBuffer> {
  const rate = options.sampleRate;
  const fps = options.fps ?? 25;
  const a = options.crest ?? EBU_R68_CREST;
  if (
    !(Number.isInteger(rate) && rate >= 8000) ||
    !(a > 0 && a <= 1) ||
    !(fps >= 1 && fps <= 120)
  )
    throw new GenerateError("option", "blip : réglage hors de ses bornes");
  const out = new Float32Array(Math.round(rate / fps));
  tone(out, rate, 1000, a, 0, 1);
  return out;
}
