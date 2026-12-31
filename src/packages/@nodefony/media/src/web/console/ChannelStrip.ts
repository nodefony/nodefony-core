/**
 * Tranche du lecteur TV — epic §3 (tranche : fader en dB, bouton mono) et §9
 * `console/ChannelStrip.ts`, plus trois INSERTS que l'epic laisse hors
 * périmètre et que la TV réclame (dialogue, nuit, coupe-bas).
 *
 *            ┌─ ½(G+D) ─ présence ─ centre ─┐
 *   entrée ─ ┤                              ├─ recomposition G/D ─┬─ direct ────┬─┬─ direct ─────────────┬─ intensité ─ fader ─ sortie
 *            └─ ½(G−D) ──────────── côtés ──┘                     └─ passe-haut ┘ └─ compresseur ─ nuit ─┘
 *
 * Invariants (prouvés hors temps réel, `OfflineAudioContext`) :
 *  - tout éteint, la sortie EST l'entrée (à l'arrondi flottant près) ;
 *  - chaque réglage est une rampe `setTargetAtTime` : aucune discontinuité ;
 *  - mono = côtés à zéro, soit `½(G + D)` sur les deux canaux — le résultat
 *    de la sommation normalisée (Web Audio API §4.2), obtenu par une rampe
 *    plutôt que par le `channelCount = 1` de l'epic, qui basculerait d'un coup ;
 *  - une source `broadcast` n'a AUCUN de ces nœuds : entrée et sortie sont le
 *    même point, et chaque réglage lève `MediaPolicyError`.
 *
 * Console (sous-ticket 4) — la même tranche porte aussi, sans nœud de plus
 * tant qu'on ne s'en sert pas :
 *  - `gain()` : le gain d'ENTRÉE (« trim »), sur le nœud d'entrée lui-même ;
 *  - `pan()` : un `StereoPannerNode` inséré avant le fader à la PREMIÈRE
 *    balance demandée (au centre, il est l'identité d'un signal stéréo) ;
 *  - `mute()` : un `GainNode` à lui, APRÈS le fader, mené à zéro — le fader
 *    garde sa position et son gain ;
 *  - `postFader` : le point d'écoute APRÈS le fader et la balance, AVANT le
 *    mute — l'écoute AFL (« after-fader listen ») ;
 *  - `preFader` : le point d'écoute AVANT le fader et le mute (après trim,
 *    coupe-bas, mono, égaliseur, balance) — un `GainNode` à 1, donc
 *    l'identité. C'est là que la console prend son écoute PFL (« pre-fader
 *    listen », le solo) et ses envois pré-fader ;
 *  - `eq()` : un égaliseur 3 bandes de console — grave en plateau (repère
 *    80 Hz), médium en cloche à fréquence réglable (100 Hz … 8 kHz), aigu en
 *    plateau (repère 12 kHz), ±15 dB chacun. Trois `BiquadFilterNode` insérés après
 *    l'intensité et avant la balance, à la PREMIÈRE demande : à 0 dB, un
 *    filtre en plateau ou en cloche a ses coefficients de numérateur égaux à
 *    ceux du dénominateur, il est l'identité (à l'arrondi flottant près). Le
 *    lecteur TV ne le demande jamais et n'en paie pas les nœuds. `on: false`
 *    ramène les trois gains à 0 dB en rampe, en gardant les réglages.
 */
import { MediaPolicyError, assertAllowed } from "../../model/policy";
import type { Gain, SourceKind } from "../../model/types";
import { clampDb, dbToGain } from "../../model/units";
import { CROSSFADE_TAU_S, rampTo } from "../engine/Ramp";
import { afvBetween } from "./afv";
import type { IAfv } from "./afv";
import {
  DIALOGUE,
  LOW_CUT,
  NEUTRAL_SETTINGS,
  NIGHT_MODE,
  NORMALIZER,
  clampGainDb,
} from "./presets";
import type { IStripSettings } from "./presets";

/** Bornes du gain d'entrée (« trim »), en dB. */
export const TRIM_MIN_DB = -20;
/** Le gain d'entrée se règle de −20 à +20 dB. */
export const TRIM_MAX_DB = 20;

/** Égaliseur 3 bandes : correction maximale de chaque bande, en dB (±). */
export const EQ_GAIN_MAX_DB = 15;
/**
 * Repères des plateaux, en Hz : ce qu'une console grave sur sa face (80 Hz,
 * 12 kHz) — le point où, bouton à fond, le plateau est à 3 dB de son plein
 * effet.
 */
export const EQ_LOW_HZ = 80;
/**
 * Repère de l'aigu de l'égaliseur, en Hz : la fréquence à AFFICHER (son filtre
 * est réglé sur {@link EQ_HIGH_SHELF_HZ}).
 */
export const EQ_HIGH_HZ = 12_000;
/**
 * Fréquences réellement données aux `BiquadFilterNode`. Pour Web Audio, la
 * fréquence d'un plateau est le MILIEU de sa pente (Audio EQ Cookbook, S = 1) :
 * posé à 80 Hz, le grave n'y fait que la moitié de sa correction (+7,5 dB sur
 * +15). Placé à 121 Hz (×1,52) et l'aigu à 8,9 kHz (÷1,35), un bouton à
 * +15 dB donne +12,0 dB aux repères — calculé sur les formules de la
 * spécification, mesuré en rendu réel (test « repères à −3 dB »).
 */
export const EQ_LOW_SHELF_HZ = 121;
/**
 * Fréquence du filtre d'aigu, en Hz : celle qui donne le gain voulu au repère
 * {@link EQ_HIGH_HZ}.
 */
export const EQ_HIGH_SHELF_HZ = 8_900;
/** Course de la fréquence du médium, en Hz. */
export const EQ_MID_MIN_HZ = 100;
/** Le médium de l'égaliseur ne monte pas plus haut, en Hz. */
export const EQ_MID_MAX_HZ = 8_000;
/** Largeur de la cloche du médium : Q = 0,7, environ deux octaves. */
export const EQ_MID_Q = 0.7;

/** Les réglages de l'égaliseur d'une tranche. */
export interface IEqSettings {
  /** Égaliseur en service ; éteint, les trois bandes reviennent à 0 dB. */
  on: boolean;
  /** Plateau grave, en dB (±15). */
  lowDb: number;
  /** Cloche du médium, en dB (±15). */
  midDb: number;
  /** Fréquence du médium, en Hz (100 … 8 000). */
  midHz: number;
  /** Plateau aigu, en dB (±15). */
  highDb: number;
}

/** Égaliseur à plat : en service, les trois bandes à 0 dB, médium à 1 kHz. */
export const FLAT_EQ: Readonly<IEqSettings> = Object.freeze({
  on: true,
  lowDb: 0,
  midDb: 0,
  midHz: 1_000,
  highDb: 0,
});

/** Une valeur bornée ; un `NaN` ou un infini garde la valeur en place. */
const bounded = (value: number, min: number, max: number, keep: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : keep;

/** Fusionne une demande partielle dans les réglages en place, bornée. */
export function nextEq(
  current: Readonly<IEqSettings>,
  patch: Partial<IEqSettings>,
): IEqSettings {
  const band = (value: number | undefined, keep: number) =>
    value === undefined
      ? keep
      : bounded(value, -EQ_GAIN_MAX_DB, EQ_GAIN_MAX_DB, keep);
  return {
    on: patch.on ?? current.on,
    lowDb: band(patch.lowDb, current.lowDb),
    midDb: band(patch.midDb, current.midDb),
    midHz:
      patch.midHz === undefined
        ? current.midHz
        : bounded(patch.midHz, EQ_MID_MIN_HZ, EQ_MID_MAX_HZ, current.midHz),
    highDb: band(patch.highDb, current.highDb),
  };
}

/** Ce qu'une fabrique de tranche reçoit. */
export interface IChannelStripOptions {
  /** Bornes du fader, en dB (défaut : celles du lecteur TV, −24 … +6). */
  readonly faderMinDb?: number | undefined;
  /** Voir `faderMinDb`. */
  readonly faderMaxDb?: number | undefined;
  /**
   * Canaux d'une source MULTICANALE (disposition nommée, ADR D21 : 6 en 5.1,
   * 8 en 7.1). Au-delà de 2, la chaîne garde ses N canaux (point 2) et
   * refuse ce que la norme borne à deux canaux (point 3). Une fabrique qui
   * ne sait pas le faire LÈVE : elle ne replie pas en silence.
   */
  readonly channels?: number | undefined;
  /**
   * Le canal CENTRAL d'une source multicanale (`-1` ou absent : aucun) :
   * celui que relève le dialogue (D21, point 9). Sans lui, le dialogue est
   * refusé (`channels`).
   */
  readonly centre?: number | undefined;
}

/**
 * L'égaliseur 3 bandes d'une tranche, stéréo ou multicanale : trois
 * `BiquadFilterNode` créés à la PREMIÈRE demande qui sort du plat, posés par
 * `place(grave, aigu)` — à 0 dB, un plateau ou une cloche est l'identité, pas
 * un échantillon ne change. Ensuite, seul ce qui change est mené en rampe
 * (chaque paramètre en automation fait recalculer les coefficients de son
 * filtre à chaque échantillon, pendant ≈ 7 τ). `count` : canaux fixes des
 * filtres (multicanal) ; `0` : ceux du signal.
 */
function createEq(
  ctx: BaseAudioContext,
  count: number,
  place: (low: AudioNode, high: AudioNode) => void,
): { readonly high: AudioNode | null; apply(s: Readonly<IEqSettings>): void } {
  let bands: [BiquadFilterNode, BiquadFilterNode, BiquadFilterNode] | null =
    null;
  /** Les cibles déjà données : grave, médium, aigu, fréquence du médium. */
  const applied = [0, 0, 0, NaN];
  const band = (type: BiquadFilterType, hz: number): BiquadFilterNode => {
    const f = ctx.createBiquadFilter();
    if (count > 0) fixed(f, count);
    f.type = type;
    f.frequency.value = hz;
    f.gain.value = 0;
    return f;
  };
  const lead = (i: number, param: AudioParam, target: number): void => {
    if (target !== applied[i]) rampTo(ctx, param, target);
    applied[i] = target;
  };
  return {
    get high() {
      return bands === null ? null : bands[2];
    },
    apply(s) {
      if (bands === null) {
        // Rien à corriger : l'égaliseur reste hors du graphe. La fréquence du
        // médium est retenue et posée à l'insertion.
        if (!s.on || (s.lowDb === 0 && s.midDb === 0 && s.highDb === 0)) return;
        const low = band("lowshelf", EQ_LOW_SHELF_HZ);
        const peak = band("peaking", s.midHz);
        peak.Q.value = EQ_MID_Q;
        const high = band("highshelf", EQ_HIGH_SHELF_HZ);
        low.connect(peak).connect(high);
        place(low, high);
        bands = [low, peak, high];
        applied[3] = s.midHz;
      }
      const [low, peak, high] = bands;
      lead(0, low.gain, s.on ? s.lowDb : 0);
      lead(1, peak.gain, s.on ? s.midDb : 0);
      lead(2, high.gain, s.on ? s.highDb : 0);
      lead(3, peak.frequency, s.midHz);
    },
  };
}

/** Temps laissé au compresseur fraîchement branché pour remplir son pré-retard. */
const COMPRESSOR_PRIME_S = 0.02;

/**
 * Une tranche : tous ses réglages glissent, aucun ne claque. Dans une console,
 * passer par `IConsoleChannel`, qui sait aussi placer, envoyer et protéger un
 * `broadcast`.
 */
export interface IChannelStrip {
  /** Le type de sa source : ce qu'il interdit lève `MediaPolicyError`. */
  readonly kind: SourceKind;
  /** Où brancher la source ; point d'écoute « avant tout traitement ». */
  readonly input: AudioNode;
  /**
   * Point d'écoute « avant le fader et le mute » : ce qu'un solo PFL prend.
   * Une dérivation seulement — rien ne s'y insère.
   */
  readonly preFader: AudioNode;
  /**
   * Point d'écoute « après le fader et la balance, avant le mute » : ce qu'un
   * solo AFL prend. Une dérivation seulement.
   */
  readonly postFader: AudioNode;
  /** À brancher sur la sortie : après le fader et le mute. */
  readonly output: AudioNode;
  /** Les réglages en place ; le même objet, tenu à jour. */
  readonly settings: Readonly<IStripSettings>;
  /** Correction d'intensité en place, en dB (cf {@link IChannelStrip.trim}). */
  readonly trimDb: Gain;
  /** Gain d'entrée en place, en dB. */
  readonly inputDb: Gain;
  /** Balance en place : −1 (gauche) … 0 … +1 (droite). */
  readonly panValue: number;
  /** Coupée par `mute`. */
  readonly muted: boolean;
  /** Égaliseur 3 bandes en place. */
  readonly eqSettings: Readonly<IEqSettings>;
  /**
   * Règle l'égaliseur (champs absents : inchangés), en rampe. Insère ses
   * trois filtres à la première demande qui sort du plat.
   */
  eq(patch: Partial<IEqSettings>): void;
  /** Fader en dB (borné), en rampe. */
  fader(db: Gain): void;
  /** Gain d'ENTRÉE (« trim »), en dB, borné à ±20 : avant tout traitement. */
  gain(db: Gain): void;
  /** Balance gauche/droite, −1 … +1. */
  pan(value: number): void;
  /** Coupe la tranche ; le fader garde sa position. */
  mute(on: boolean): void;
  /**
   * Le son suit l'image (AFV, ADR D16, D18 F7) : gain 0 … 1 que la régie
   * donne à la tranche selon la place de son image à l'antenne, en rampe ;
   * `at` (temps du contexte) : à cet instant, posé d'avance. Un gain à lui,
   * entre le fader et le mute, branché seulement hors du repos (≠ 1) ; le
   * fader garde sa position. Voir {@link IAfv}.
   */
  afv(gain: number, at?: number): void;
  /**
   * Le son suit l'image, programmé (ADR D18, F7) : la courbe `values`
   * (`AFV_POINTS` gains, copiés) de `at` à `at + durationS` (temps du
   * contexte) — un AUTO, un fondu au noir, à l'échantillon.
   */
  afvCurve(values: Float32Array, at: number, durationS: number): void;
  /** Voix en avant : le centre monte, les côtés baissent (`DIALOGUE`). */
  dialogue(on: boolean): void;
  /** Mode nuit : dynamique réduite (`NIGHT_MODE`). */
  night(on: boolean): void;
  /** Coupe-bas. */
  lowCut(on: boolean): void;
  /** Somme les deux côtés, ½(G + D), en fondu. */
  mono(on: boolean): void;
  /** Correction d'intensité (normalisation entre chaînes) : lente, distincte du fader. */
  trim(db: Gain): void;
  /** Pose d'un coup les réglages retenus d'une visite précédente, en rampe. */
  apply(settings: IStripSettings): void;
  /** Tout au neutre : le son d'origine, sans coupure. */
  bypass(): void;
  /** Réduction appliquée par le compresseur à cet instant, en dB (≤ 0). */
  reduction(): number;
  /**
   * Pose les inserts (`first … last`, une chaîne qui rend ce qu'elle reçoit)
   * après l'égaliseur et avant la balance : l'écoute PFL et les envois
   * pré-fader entendent le son traité. Appelé une fois, par la console.
   * Absent : cette fabrique de tranche ne sait pas les porter.
   */
  insertAt?(first: AudioNode, last: AudioNode): void;
  /**
   * Rend ce que la tranche occupe hors du graphe (l'emplacement d'une banque
   * WebAssembly, le débranchement en attente du gain AFV). Absent : rien à
   * rendre, débrancher suffit.
   */
  dispose?(): void;
}

/**
 * Construit la tranche dans le contexte REÇU (temps réel ou hors ligne). Les
 * nœuds sont créés une fois ; plus rien ne se rebranche ensuite, à l'exception
 * du compresseur, débranché quand le mode nuit est éteint (son coût n'est pas
 * nul sur un Raspberry Pi).
 */
/** Fabrique une tranche : {@link createChannelStrip}, ou celle d'une banque WebAssembly. */
export type StripFactory = (
  ctx: BaseAudioContext,
  kind: SourceKind,
  options?: IChannelStripOptions,
) => IChannelStrip;

/**
 * Fabrique une tranche en nœuds du navigateur. La console l'appelle d'elle-même
 * ; à employer seule pour un lecteur sans console.
 */
export function createChannelStrip(
  ctx: BaseAudioContext,
  kind: SourceKind,
  options: IChannelStripOptions = {},
): IChannelStrip {
  const settings: IStripSettings = { ...NEUTRAL_SETTINGS };
  /** Hors ligne, aucun minuteur : le rendu ne suit pas l'horloge murale (cf Console, AudioGraph). */
  const realtime =
    typeof AudioContext !== "undefined" && ctx instanceof AudioContext;
  let eqSettings: IEqSettings = { ...FLAT_EQ };
  let trimDb = 0;
  let inputDb = 0;
  let panValue = 0;
  let muted = false;
  /** Le son qui suit l'image (AFV) : créé à la première demande. */
  let afv: IAfv | null = null;
  const follow = (): IAfv =>
    (afv ??= afvBetween(ctx, fader, gate, () => ctx.createGain()));
  const clampFader =
    options.faderMinDb === undefined && options.faderMaxDb === undefined
      ? clampGainDb
      : (db: number) =>
          clampDb(db, options.faderMinDb ?? -Infinity, options.faderMaxDb ?? 0);

  // Entrée stéréo explicite : une chaîne mono est copiée à gauche et à droite.
  const input = ctx.createGain();
  input.channelCount = 2;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "speakers";

  if (kind === "broadcast") {
    const refuse = (): void => assertAllowed(kind, "insert");
    return {
      kind,
      input,
      preFader: input,
      postFader: input,
      output: input,
      settings,
      trimDb: 0,
      inputDb: 0,
      panValue: 0,
      muted: false,
      eqSettings,
      eq: refuse,
      fader: () => assertAllowed(kind, "gain"),
      gain: () => assertAllowed(kind, "gain"),
      pan: () => assertAllowed(kind, "pan"),
      // Cette tranche-ci n'a AUCUN nœud : le niveau d'un programme protégé
      // (fader, mute) est porté par la console, pas par elle.
      mute: () => assertAllowed(kind, "gain"),
      afv: () => assertAllowed(kind, "gain"),
      afvCurve: () => assertAllowed(kind, "gain"),
      dialogue: refuse,
      night: refuse,
      lowCut: refuse,
      mono: () => assertAllowed(kind, "channels"),
      trim: () => assertAllowed(kind, "normalize"),
      apply: refuse,
      bypass: () => undefined,
      reduction: () => 0,
    };
  }
  assertAllowed(kind, "gain");
  if ((options.channels ?? 2) > 2)
    return createMultichannelStrip(
      ctx,
      kind,
      options.channels ?? 2,
      options.centre ?? -1,
      { settings, clampFader },
    );

  const mono = (gain: number) => {
    const g = ctx.createGain();
    g.channelCount = 1;
    g.channelCountMode = "explicit";
    g.gain.value = gain;
    return g;
  };

  // ── Matrice M/S ──
  const split = ctx.createChannelSplitter(2);
  const mid = mono(0.5); // ½(G + D) : ses deux entrées s'additionnent
  const sidePlus = mono(0.5);
  const sideMinus = mono(-0.5);
  const presence = ctx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = DIALOGUE.presenceHz;
  presence.Q.value = DIALOGUE.presenceQ;
  presence.gain.value = 0;
  const midGain = mono(1);
  const sideGain = mono(1);
  const sideInvert = mono(-1);
  const merge = ctx.createChannelMerger(2);

  input.connect(split);
  split.connect(mid, 0);
  split.connect(mid, 1);
  split.connect(sidePlus, 0);
  split.connect(sideMinus, 1);
  mid.connect(presence).connect(midGain);
  sidePlus.connect(sideGain);
  sideMinus.connect(sideGain);
  // G = M + S ; D = M − S.
  midGain.connect(merge, 0, 0);
  sideGain.connect(merge, 0, 0);
  midGain.connect(merge, 0, 1);
  sideGain.connect(sideInvert).connect(merge, 0, 1);

  // ── Coupe-bas : fondu entre le direct et le passe-haut ──
  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = LOW_CUT.hz;
  // `Q` d'un passe-haut Web Audio est en dB (§1.13.5) : Butterworth = −3,01 dB.
  highpass.Q.value = 20 * Math.log10(LOW_CUT.q);
  const flat = ctx.createGain();
  const cut = ctx.createGain();
  cut.gain.value = 0;
  const tone = ctx.createGain();
  merge.connect(flat).connect(tone);
  merge.connect(highpass).connect(cut).connect(tone);

  // ── Mode nuit : fondu entre le direct et le compresseur ──
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = NIGHT_MODE.threshold;
  compressor.knee.value = NIGHT_MODE.knee;
  compressor.ratio.value = NIGHT_MODE.ratio;
  compressor.attack.value = NIGHT_MODE.attack;
  compressor.release.value = NIGHT_MODE.release;
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  wet.gain.value = 0;
  const level = ctx.createGain(); // correction d'intensité
  // Point d'écoute pré-fader : gain 1, jamais réglé (× 1 est exact).
  const pre = ctx.createGain();
  const fader = ctx.createGain();
  // Le mute, après le fader : entre les deux, le point d'écoute AFL.
  const gate = ctx.createGain();
  tone.connect(dry).connect(level);
  compressor.connect(wet).connect(level);
  level.connect(pre).connect(fader).connect(gate);

  let compressorWired = false;
  let unwire: ReturnType<typeof setTimeout> | null = null;

  const setFader = () =>
    rampTo(
      ctx,
      fader.gain,
      dbToGain(settings.gainDb + (settings.dialogue ? DIALOGUE.trimDb : 0)),
    );
  /** La balance n'existe qu'une fois demandée : une tranche TV n'en paie pas le nœud. */
  let panner: StereoPannerNode | null = null;
  /** Les inserts (`insertAt`), entre l'égaliseur et la balance. */
  let rack: { readonly first: AudioNode; readonly last: AudioNode } | null =
    null;
  /**
   * Insère `first … last` entre `prev` et `next`, à la place de leur câble.
   * Les deux branchements se font dans le même tour, donc entre deux blocs de
   * rendu ; ce qui s'insère est l'identité au moment où il entre (balance au
   * centre, égaliseur à plat) : pas un échantillon ne change.
   */
  const insert = (
    prev: AudioNode,
    next: AudioNode,
    first: AudioNode,
    last: AudioNode,
  ): void => {
    prev.connect(first);
    last.connect(next);
    prev.disconnect(next);
  };
  /** L'égaliseur non plus : grave, médium, aigu, entre l'intensité et la balance. */
  const eq = createEq(ctx, 0, (low, high) => {
    insert(level, rack?.first ?? panner ?? pre, low, high);
  });
  /** Les côtés portent deux réglages : mono (zéro) et dialogue (atténués). */
  const setSides = () =>
    rampTo(
      ctx,
      sideGain.gain,
      settings.mono ? 0 : settings.dialogue ? dbToGain(DIALOGUE.sideDb) : 1,
      CROSSFADE_TAU_S,
    );

  const strip: IChannelStrip = {
    kind,
    input,
    preFader: pre,
    postFader: fader,
    output: gate,
    settings,
    get trimDb() {
      return trimDb;
    },
    get inputDb() {
      return inputDb;
    },
    get panValue() {
      return panValue;
    },
    get muted() {
      return muted;
    },
    get eqSettings() {
      return eqSettings;
    },
    eq(patch) {
      assertAllowed(kind, "insert");
      eqSettings = nextEq(eqSettings, patch);
      eq.apply(eqSettings);
    },
    fader(db) {
      settings.gainDb = clampFader(db);
      setFader();
    },
    gain(db) {
      inputDb = clampDb(db, TRIM_MIN_DB, TRIM_MAX_DB);
      rampTo(ctx, input.gain, dbToGain(inputDb));
    },
    pan(value) {
      assertAllowed(kind, "pan");
      panValue = Number.isNaN(value) ? 0 : Math.min(1, Math.max(-1, value));
      if (panner === null) {
        if (panValue === 0) return;
        // Inséré au centre, où il ne change pas un échantillon d'un signal
        // stéréo (Web Audio API §1.31.2) ; après les inserts ou l'égaliseur, s'il y en a.
        panner = ctx.createStereoPanner();
        insert(rack?.last ?? eq.high ?? level, pre, panner, panner);
      }
      rampTo(ctx, panner.pan, panValue);
    },
    mute(on) {
      assertAllowed(kind, "mute");
      muted = on;
      rampTo(ctx, gate.gain, on ? 0 : 1);
    },
    afv(gain, at) {
      follow().set(gain, at);
    },
    afvCurve(values, at, durationS) {
      follow().curve(values, at, durationS);
    },
    insertAt(first, last) {
      insert(eq.high ?? level, panner ?? pre, first, last);
      rack = { first, last };
    },
    dispose() {
      afv?.dispose();
    },
    dialogue(on) {
      assertAllowed(kind, "insert");
      settings.dialogue = on;
      rampTo(ctx, presence.gain, on ? DIALOGUE.presenceDb : 0, CROSSFADE_TAU_S);
      rampTo(
        ctx,
        midGain.gain,
        on ? dbToGain(DIALOGUE.midDb) : 1,
        CROSSFADE_TAU_S,
      );
      setSides();
      setFader();
    },
    night(on) {
      assertAllowed(kind, "insert");
      settings.night = on;
      if (unwire !== null) clearTimeout(unwire);
      unwire = null;
      if (on) {
        // Le compresseur sort d'abord son pré-retard (6 ms de silence dans
        // Chrome), puis le son d'un coup : un fondu parti tout de suite
        // claquerait (constaté : dérivée seconde × 6). On attend qu'il soit amorcé.
        const wait = compressorWired ? 0 : COMPRESSOR_PRIME_S;
        if (!compressorWired) tone.connect(compressor);
        compressorWired = true;
        rampTo(ctx, dry.gain, 0, CROSSFADE_TAU_S, wait);
        rampTo(
          ctx,
          wet.gain,
          dbToGain(NIGHT_MODE.trimDb),
          CROSSFADE_TAU_S,
          wait,
        );
        return;
      }
      rampTo(ctx, dry.gain, 1, CROSSFADE_TAU_S);
      rampTo(ctx, wet.gain, 0, CROSSFADE_TAU_S);
      // Une fois le fondu fini (≈ 7 τ : −60 dB), le compresseur ne coûte plus rien.
      // Hors ligne, il reste branché, à gain nul : un minuteur mural y
      // débrancherait au hasard du rendu, et survivrait au contexte.
      if (!realtime) return;
      unwire = setTimeout(() => {
        unwire = null;
        if (settings.night || !compressorWired) return;
        tone.disconnect(compressor);
        compressorWired = false;
      }, CROSSFADE_TAU_S * 10_000);
    },
    lowCut(on) {
      assertAllowed(kind, "insert");
      settings.lowCut = on;
      rampTo(ctx, flat.gain, on ? 0 : 1, CROSSFADE_TAU_S);
      rampTo(ctx, cut.gain, on ? 1 : 0, CROSSFADE_TAU_S);
    },
    mono(on) {
      assertAllowed(kind, "channels");
      settings.mono = on;
      setSides();
    },
    trim(db) {
      assertAllowed(kind, "normalize");
      trimDb = db;
      rampTo(ctx, level.gain, dbToGain(db), NORMALIZER.tauS);
    },
    apply(next) {
      strip.dialogue(next.dialogue);
      strip.night(next.night);
      strip.lowCut(next.lowCut);
      strip.mono(next.mono);
      strip.fader(next.gainDb);
      settings.normalize = next.normalize;
      if (!next.normalize && trimDb !== 0) strip.trim(0);
    },
    bypass() {
      strip.apply(NEUTRAL_SETTINGS);
    },
    reduction() {
      return compressorWired ? compressor.reduction : 0;
    },
  };
  return strip;
}

/**
 * Un nœud à `count` canaux FIXES, sans mixage : `explicit` et `discrete`
 * (D14, D21 point 2) — aucun canal n'est replié ni recopié dans un autre.
 */
function fixed<N extends AudioNode>(node: N, count: number): N {
  node.channelCount = count;
  node.channelCountMode = "explicit";
  node.channelInterpretation = "discrete";
  return node;
}

/**
 * La tranche d'une source MULTICANALE (ADR D21, points 2, 3 et 9) : la chaîne
 * de la tranche stéréo, à N canaux, sans ce que la norme borne à deux canaux.
 *
 *   entrée (trim) ─ dialogue ─┬─ direct ────┬─ intensité ─ [égaliseur] ─ pré ─ fader ─ mute
 *                             └─ passe-haut ┘
 *
 * Le dialogue (point 9) porte sur le canal CENTRAL ce que la stéréo porte
 * sur ½(G + D) : la bosse de présence et `DIALOGUE.midDb` ; tous les autres
 * canaux (avant, ambiances, LFE) prennent `DIALOGUE.sideDb`, le fader
 * `DIALOGUE.trimDb`. Mêmes constantes, mêmes fondus. Ses nœuds sont en
 * place dès la création, à l'identité (gains à 1, bosse à 0 dB), comme la
 * matrice somme/différence de la stéréo : un séparateur ; C par la présence
 * et son gain vers une réunion à lui ; les autres canaux vers une seconde
 * réunion et leur gain commun (`sides`) ; les deux se somment ensuite.
 *
 * Chaque nœud est à N canaux `explicit` `discrete` : un `BiquadFilterNode`
 * filtre chaque canal à part, avec les mêmes coefficients (Web Audio §1.13) ;
 * un `GainNode` les multiplie tous par le même gain. Mêmes rampes (D5),
 * mêmes bornes, mêmes repères que la tranche stéréo.
 *
 * Refusés, `MediaPolicyError` `channels` (un refus codé, pas un interdit) :
 *  - balance et mono : leur formule (`StereoPannerNode`, ½(G + D)) est celle
 *    d'une paire, et le `StereoPannerNode` est borné à deux canaux (§1.30) ;
 *  - nuit : le `DynamicsCompressorNode` aussi (§1.19), et un compresseur
 *    LIÉ sur N canaux (une seule réduction pour tous, sinon l'image bouge)
 *    demande un `AudioWorklet` — un chantier à part ;
 *  - dialogue sans canal central.
 */
function createMultichannelStrip(
  ctx: BaseAudioContext,
  kind: SourceKind,
  channels: number,
  centre: number,
  shared: {
    settings: IStripSettings;
    clampFader: (db: number) => number;
  },
): IChannelStrip {
  const { settings, clampFader } = shared;
  const refuse = (): never => {
    throw new MediaPolicyError(kind, "channels", channels);
  };
  const gain = (): GainNode => fixed(ctx.createGain(), channels);
  const input = gain();
  const highpass = fixed(ctx.createBiquadFilter(), channels);
  highpass.type = "highpass";
  highpass.frequency.value = LOW_CUT.hz;
  highpass.Q.value = 20 * Math.log10(LOW_CUT.q);
  const flat = gain();
  const cut = gain();
  cut.gain.value = 0;
  const level = gain();
  const pre = gain();
  const fader = gain();
  const gate = gain();
  /** Ce qui suit le dialogue (l'entrée, s'il n'y a pas de centre). */
  let voiced: AudioNode = input;
  /** Le dialogue : gain commun (`sides`), présence et correction de C. */
  let sides: GainNode | null = null;
  let presence: BiquadFilterNode | null = null;
  let lift: GainNode | null = null;
  if (centre >= 0 && centre < channels) {
    const split = ctx.createChannelSplitter(channels);
    const merge = ctx.createChannelMerger(channels);
    presence = ctx.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = DIALOGUE.presenceHz;
    presence.Q.value = DIALOGUE.presenceQ;
    presence.gain.value = 0;
    lift = fixed(ctx.createGain(), 1);
    sides = gain();
    const alone = ctx.createChannelMerger(channels);
    input.connect(split);
    for (let c = 0; c < channels; c++)
      if (c === centre)
        split.connect(presence, c).connect(lift).connect(alone, 0, c);
      else split.connect(merge, c, c);
    merge.connect(sides);
    // C a son propre chemin, à part du gain commun : la même rampe unique
    // que ½(G + D) de la stéréo. Les deux se somment à l'entrée suivante
    // (chacun est nul sur les canaux de l'autre).
    alone.connect(flat);
    alone.connect(highpass);
    voiced = sides;
  }
  voiced.connect(flat).connect(level);
  voiced.connect(highpass).connect(cut).connect(level);
  level.connect(pre).connect(fader).connect(gate);
  const setFader = (): void => {
    rampTo(
      ctx,
      fader.gain,
      dbToGain(settings.gainDb + (settings.dialogue ? DIALOGUE.trimDb : 0)),
    );
  };

  let eqSettings: IEqSettings = { ...FLAT_EQ };
  let trimDb = 0;
  let inputDb = 0;
  let muted = false;
  /** Le son qui suit l'image (AFV) : créé à la première demande, à N canaux fixes. */
  let afv: IAfv | null = null;
  const follow = (): IAfv => (afv ??= afvBetween(ctx, fader, gate, gain));
  /** Les inserts (`insertAt`) : ce qui suit l'égaliseur ; sans eux, le point pré-fader. */
  let after: AudioNode = pre;
  const eq = createEq(ctx, channels, (low, high) => {
    level.connect(low);
    high.connect(after);
    level.disconnect(after);
  });
  const strip: IChannelStrip = {
    kind,
    input,
    preFader: pre,
    postFader: fader,
    output: gate,
    settings,
    get trimDb() {
      return trimDb;
    },
    get inputDb() {
      return inputDb;
    },
    panValue: 0,
    get muted() {
      return muted;
    },
    get eqSettings() {
      return eqSettings;
    },
    eq(patch) {
      assertAllowed(kind, "insert");
      eqSettings = nextEq(eqSettings, patch);
      eq.apply(eqSettings);
    },
    fader(db) {
      settings.gainDb = clampFader(db);
      setFader();
    },
    gain(db) {
      inputDb = clampDb(db, TRIM_MIN_DB, TRIM_MAX_DB);
      rampTo(ctx, input.gain, dbToGain(inputDb));
    },
    pan: refuse,
    mute(on) {
      assertAllowed(kind, "mute");
      muted = on;
      rampTo(ctx, gate.gain, on ? 0 : 1);
    },
    afv(g, at) {
      follow().set(g, at);
    },
    afvCurve(values, at, durationS) {
      follow().curve(values, at, durationS);
    },
    insertAt(first, last) {
      const prev = eq.high ?? level;
      prev.connect(first);
      last.connect(pre);
      prev.disconnect(pre);
      after = first;
    },
    dispose() {
      afv?.dispose();
    },
    dialogue(on) {
      assertAllowed(kind, "insert");
      if (sides === null || presence === null || lift === null) {
        if (on) refuse();
        return;
      }
      settings.dialogue = on;
      rampTo(ctx, presence.gain, on ? DIALOGUE.presenceDb : 0, CROSSFADE_TAU_S);
      rampTo(
        ctx,
        lift.gain,
        on ? dbToGain(DIALOGUE.midDb) : 1,
        CROSSFADE_TAU_S,
      );
      rampTo(
        ctx,
        sides.gain,
        on ? dbToGain(DIALOGUE.sideDb) : 1,
        CROSSFADE_TAU_S,
      );
      setFader();
    },
    night(on) {
      if (on) refuse();
    },
    lowCut(on) {
      assertAllowed(kind, "insert");
      settings.lowCut = on;
      rampTo(ctx, flat.gain, on ? 0 : 1, CROSSFADE_TAU_S);
      rampTo(ctx, cut.gain, on ? 1 : 0, CROSSFADE_TAU_S);
    },
    mono(on) {
      if (on) refuse();
    },
    trim(db) {
      assertAllowed(kind, "normalize");
      trimDb = db;
      rampTo(ctx, level.gain, dbToGain(db), NORMALIZER.tauS);
    },
    apply(next) {
      strip.dialogue(next.dialogue);
      strip.night(next.night);
      strip.lowCut(next.lowCut);
      strip.mono(next.mono);
      strip.fader(next.gainDb);
      settings.normalize = next.normalize;
      if (!next.normalize && trimDb !== 0) strip.trim(0);
    },
    bypass() {
      strip.apply(NEUTRAL_SETTINGS);
    },
    reduction: () => 0,
  };
  return strip;
}
