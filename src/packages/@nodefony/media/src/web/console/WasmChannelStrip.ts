/**
 * POC — la tranche de console en UN nœud : un `AudioWorkletNode` dont le
 * calcul est un module WebAssembly compilé depuis Rust
 * (`app/frontend/wasm/strip/`). Même interface que {@link createChannelStrip}
 * (`IChannelStrip`), mêmes réglages, mêmes rampes : les deux s'échangent, et
 * les tests de rendu comparent leurs sorties échantillon par échantillon.
 *
 * Différences assumées du POC :
 *  - tous les étages calculent toujours (égaliseur, balance, présence,
 *    coupe-bas) : le cas le plus défavorable, sans insertion paresseuse ;
 *  - le mode nuit (compresseur) n'est pas porté : `night(true)` lève.
 *
 * Les réglages partent en événements par le port du nœud (pas
 * d'`AudioParam`, trop coûteux sur le Pi) : le module calcule les rampes.
 *
 * Les trois points d'écoute sont trois `GainNode` à 1 branchés sur les trois
 * sorties du processeur (PRÉ, POST, SORTIE) : la console s'y branche comme
 * sur ceux de la tranche native.
 */
import { assertAllowed } from "../../model/policy";
import { RAMP_TAU_S, clampDb, dbToGain } from "../../model/units";
import { CROSSFADE_TAU_S } from "../engine/Ramp";
import { loadWorklet } from "../engine/worklets/loadWorklet";
import {
  STRIP_PARAMS,
  STRIP_PROCESSOR,
  stripWorkletSource,
} from "../engine/worklets/strip.worklet";
import type {
  IStripConstants,
  IStripProcessorOptions,
  StripEvent,
  StripParam,
} from "../engine/worklets/strip.worklet";
import {
  EQ_HIGH_SHELF_HZ,
  EQ_LOW_SHELF_HZ,
  EQ_MID_Q,
  FLAT_EQ,
  TRIM_MAX_DB,
  TRIM_MIN_DB,
  createChannelStrip,
  nextEq,
} from "./ChannelStrip";
import type {
  IChannelStrip,
  IChannelStripOptions,
  IEqSettings,
} from "./ChannelStrip";
import type { SourceKind } from "../../model/types";
import {
  DIALOGUE,
  LOW_CUT,
  NEUTRAL_SETTINGS,
  NORMALIZER,
  clampGainDb,
} from "./presets";
import type { IStripSettings } from "./presets";

/** Les repères de la tranche native, transmis au module. */
export const STRIP_CONSTANTS: Readonly<IStripConstants> = Object.freeze({
  presenceHz: DIALOGUE.presenceHz,
  presenceQ: DIALOGUE.presenceQ,
  cutHz: LOW_CUT.hz,
  cutQDb: 20 * Math.log10(LOW_CUT.q),
  lowShelfHz: EQ_LOW_SHELF_HZ,
  highShelfHz: EQ_HIGH_SHELF_HZ,
  midQ: EQ_MID_Q,
});

/** Charge le processeur de tranche dans ce contexte, une fois. */
export function loadStripWorklet(ctx: BaseAudioContext): Promise<void> {
  return loadWorklet(ctx, STRIP_PROCESSOR, stripWorkletSource);
}

/**
 * @param wasm - le binaire `strip.wasm` (copié vers chaque processeur).
 * @throws si `AudioWorklet` manque ou si le module est refusé.
 */
export async function createWasmChannelStrip(
  ctx: BaseAudioContext,
  kind: SourceKind,
  wasm: ArrayBuffer,
  options: IChannelStripOptions = {},
): Promise<IChannelStrip> {
  // Un programme protégé n'a aucun traitement : rien à porter.
  if (kind === "broadcast") return createChannelStrip(ctx, kind, options);
  assertAllowed(kind, "gain");
  await loadStripWorklet(ctx);

  const processorOptions: IStripProcessorOptions = {
    wasm,
    constants: STRIP_CONSTANTS,
  };
  const node = new AudioWorkletNode(ctx, STRIP_PROCESSOR, {
    numberOfInputs: 1,
    numberOfOutputs: 3,
    outputChannelCount: [2, 2, 2],
    // Comme l'entrée native : stéréo explicite, un mono copié à gauche et à droite.
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
    processorOptions,
  });
  const tap = (output: number) => {
    const g = ctx.createGain();
    node.connect(g, output);
    return g;
  };
  const pre = tap(0);
  const post = tap(1);
  const out = tap(2);
  /**
   * `rampTo()` de la tranche native, en événement pour le module : tenir la
   * valeur à l'instant présent, puis approcher `target` avec la constante de
   * temps `tau` (0 : valeur posée). Le module calcule la rampe.
   */
  const ramp = (name: StripParam, target: number, tau: number = RAMP_TAU_S) => {
    const event: StripEvent = [
      STRIP_PARAMS.indexOf(name),
      target,
      tau,
      ctx.currentTime,
    ];
    // Le port d'un nœud n'a pas d'origine cible (ce n'est pas `window.postMessage`).
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    node.port.postMessage(event);
  };

  const settings: IStripSettings = { ...NEUTRAL_SETTINGS };
  let eqSettings: IEqSettings = { ...FLAT_EQ };
  let eqTouched = false;
  let trimDb = 0;
  let inputDb = 0;
  let panValue = 0;
  let muted = false;
  const clampFader =
    options.faderMinDb === undefined && options.faderMaxDb === undefined
      ? clampGainDb
      : (db: number) =>
          clampDb(db, options.faderMinDb ?? -Infinity, options.faderMaxDb ?? 0);

  const setFader = () =>
    ramp(
      "fader",
      dbToGain(settings.gainDb + (settings.dialogue ? DIALOGUE.trimDb : 0)),
    );
  const setSides = () =>
    ramp(
      "sideGain",
      settings.mono ? 0 : settings.dialogue ? dbToGain(DIALOGUE.sideDb) : 1,
      CROSSFADE_TAU_S,
    );
  const applyEq = () => {
    const on = eqSettings.on;
    if (!eqTouched) {
      // Comme la tranche native, qui pose la fréquence du médium à l'insertion
      // de ses filtres, sans rampe.
      eqTouched = true;
      ramp("eqMidHz", eqSettings.midHz, 0);
    } else ramp("eqMidHz", eqSettings.midHz);
    ramp("eqLowDb", on ? eqSettings.lowDb : 0);
    ramp("eqMidDb", on ? eqSettings.midDb : 0);
    ramp("eqHighDb", on ? eqSettings.highDb : 0);
  };

  const strip: IChannelStrip = {
    kind,
    input: node,
    preFader: pre,
    postFader: post,
    output: out,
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
      applyEq();
    },
    fader(db) {
      settings.gainDb = clampFader(db);
      setFader();
    },
    gain(db) {
      inputDb = clampDb(db, TRIM_MIN_DB, TRIM_MAX_DB);
      ramp("trim", dbToGain(inputDb));
    },
    pan(value) {
      assertAllowed(kind, "pan");
      panValue = Number.isNaN(value) ? 0 : Math.min(1, Math.max(-1, value));
      ramp("pan", panValue);
    },
    mute(on) {
      assertAllowed(kind, "mute");
      muted = on;
      ramp("gate", on ? 0 : 1);
    },
    dialogue(on) {
      assertAllowed(kind, "insert");
      settings.dialogue = on;
      ramp("presenceDb", on ? DIALOGUE.presenceDb : 0, CROSSFADE_TAU_S);
      ramp("midGain", on ? dbToGain(DIALOGUE.midDb) : 1, CROSSFADE_TAU_S);
      setSides();
      setFader();
    },
    night(on) {
      assertAllowed(kind, "insert");
      if (on)
        throw new Error(
          "POC : le mode nuit (compresseur) n'est pas porté par la tranche WebAssembly",
        );
      settings.night = false;
    },
    lowCut(on) {
      assertAllowed(kind, "insert");
      settings.lowCut = on;
      ramp("flat", on ? 0 : 1, CROSSFADE_TAU_S);
      ramp("cut", on ? 1 : 0, CROSSFADE_TAU_S);
    },
    mono(on) {
      assertAllowed(kind, "channels");
      settings.mono = on;
      setSides();
    },
    trim(db) {
      assertAllowed(kind, "normalize");
      trimDb = db;
      ramp("level", dbToGain(db), NORMALIZER.tauS);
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
      return 0;
    },
  };
  return strip;
}
