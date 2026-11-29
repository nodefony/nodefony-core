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
 *    coupe-bas, mono, balance) — un `GainNode` à 1, donc l'identité. C'est là
 *    que la console prend son écoute PFL (« pre-fader listen », le solo).
 */
import { assertAllowed } from "../../model/policy";
import type { Gain, SourceKind } from "../../model/types";
import { clampDb, dbToGain } from "../../model/units";
import { CROSSFADE_TAU_S, rampTo } from "../engine/Ramp";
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
export const TRIM_MAX_DB = 20;

export interface IChannelStripOptions {
  /** Bornes du fader, en dB (défaut : celles du lecteur TV, −24 … +6). */
  faderMinDb?: number;
  faderMaxDb?: number;
}

/** Temps laissé au compresseur fraîchement branché pour remplir son pré-retard. */
const COMPRESSOR_PRIME_S = 0.02;

export interface IChannelStrip {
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
  readonly settings: Readonly<IStripSettings>;
  /** Correction d'intensité en place, en dB (cf {@link IChannelStrip.trim}). */
  readonly trimDb: Gain;
  /** Gain d'entrée en place, en dB. */
  readonly inputDb: Gain;
  /** Balance en place : −1 (gauche) … 0 … +1 (droite). */
  readonly panValue: number;
  readonly muted: boolean;
  /** Fader en dB (borné), en rampe. */
  fader(db: Gain): void;
  /** Gain d'ENTRÉE (« trim »), en dB, borné à ±20 : avant tout traitement. */
  gain(db: Gain): void;
  /** Balance gauche/droite, −1 … +1. */
  pan(value: number): void;
  /** Coupe la tranche ; le fader garde sa position. */
  mute(on: boolean): void;
  dialogue(on: boolean): void;
  night(on: boolean): void;
  lowCut(on: boolean): void;
  mono(on: boolean): void;
  /** Correction d'intensité (normalisation entre chaînes) : lente, distincte du fader. */
  trim(db: Gain): void;
  apply(settings: IStripSettings): void;
  /** Tout au neutre : le son d'origine, sans coupure. */
  bypass(): void;
  /** Réduction appliquée par le compresseur à cet instant, en dB (≤ 0). */
  reduction(): number;
}

/**
 * Construit la tranche dans le contexte REÇU (temps réel ou hors ligne). Les
 * nœuds sont créés une fois ; plus rien ne se rebranche ensuite, à l'exception
 * du compresseur, débranché quand le mode nuit est éteint (son coût n'est pas
 * nul sur un Raspberry Pi).
 */
export function createChannelStrip(
  ctx: BaseAudioContext,
  kind: SourceKind,
  options: IChannelStripOptions = {},
): IChannelStrip {
  const settings: IStripSettings = { ...NEUTRAL_SETTINGS };
  let trimDb = 0;
  let inputDb = 0;
  let panValue = 0;
  let muted = false;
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
      fader: () => assertAllowed(kind, "gain"),
      gain: () => assertAllowed(kind, "gain"),
      pan: () => assertAllowed(kind, "pan"),
      // Cette tranche-ci n'a AUCUN nœud : le niveau d'un programme protégé
      // (fader, mute) est porté par la console, pas par elle.
      mute: () => assertAllowed(kind, "gain"),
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
        // stéréo (Web Audio API §1.31.2) : les deux branchements se font
        // dans le même tour, donc entre deux blocs de rendu.
        panner = ctx.createStereoPanner();
        level.connect(panner).connect(pre);
        level.disconnect(pre);
      }
      rampTo(ctx, panner.pan, panValue);
    },
    mute(on) {
      assertAllowed(kind, "mute");
      muted = on;
      rampTo(ctx, gate.gain, on ? 0 : 1);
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
