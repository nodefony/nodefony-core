/**
 * POC — les tranches de console en WebAssembly (Rust,
 * `app/frontend/wasm/strip/`), regroupées en BANQUE : un `AudioWorkletNode`
 * porte {@link STRIP_SLOTS} tranches (un emplacement chacune), un nouveau
 * nœud s'ouvre quand tous sont pris. Chaque tranche a la même interface que
 * {@link createChannelStrip} (`IChannelStrip`), mêmes réglages, mêmes
 * rampes : les deux s'échangent, et les tests de rendu comparent leurs
 * sorties échantillon par échantillon.
 *
 * Différences assumées du POC :
 *  - tous les étages calculent toujours (égaliseur, balance, présence,
 *    coupe-bas) : le cas le plus défavorable, sans insertion paresseuse ;
 *  - le mode nuit (compresseur) n'est pas porté : `night(true)` lève.
 *
 * Les réglages partent en événements par le port du nœud (pas
 * d'`AudioParam`, trop coûteux sur le Pi) : le module calcule les rampes.
 * L'entrée d'une tranche est un `GainNode` à 1 branché sur l'entrée de son
 * emplacement ; ses trois points d'écoute (PRÉ, POST, SORTIE), trois
 * `GainNode` à 1 branchés sur ses trois sorties : la console s'y branche
 * comme sur ceux de la tranche native.
 */
import { assertAllowed } from "../../model/policy";
import { RAMP_TAU_S, clampDb, dbToGain } from "../../model/units";
import type { SourceKind } from "../../model/types";
import { CROSSFADE_TAU_S } from "../engine/Ramp";
import { loadWorklet } from "../engine/worklets/loadWorklet";
import {
  STRIP_CLOSE,
  STRIP_OPEN,
  STRIP_PARAMS,
  STRIP_PROCESSOR,
  STRIP_SLOTS,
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
  StripFactory,
} from "./ChannelStrip";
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

/** Une banque de tranches WebAssembly, prête : la création est synchrone. */
export interface IStripBank {
  /** Le nœud du worklet de chaque groupe d'emplacements (mesure, tests). */
  readonly nodes: readonly AudioWorkletNode[];
  /** Une tranche sur un emplacement libre ; la native pour un `broadcast`. */
  readonly create: StripFactory;
}

/**
 * Charge le processeur de banque dans ce contexte (une fois) et rend la
 * banque. Ne crée aucun nœud : le premier s'ouvre à la première tranche.
 * @param wasm - le binaire `strip.wasm` (copié vers chaque nœud).
 * @throws si `AudioWorklet` manque ou si le module est refusé.
 */
export async function createStripBank(
  ctx: BaseAudioContext,
  wasm: ArrayBuffer,
): Promise<IStripBank> {
  await loadWorklet(ctx, STRIP_PROCESSOR, stripWorkletSource);
  const nodes: AudioWorkletNode[] = [];
  /** Emplacements libres, par nœud. */
  const free = new Map<AudioWorkletNode, number[]>();

  const open = (): AudioWorkletNode => {
    const processorOptions: IStripProcessorOptions = {
      wasm,
      constants: STRIP_CONSTANTS,
    };
    const node = new AudioWorkletNode(ctx, STRIP_PROCESSOR, {
      numberOfInputs: STRIP_SLOTS,
      numberOfOutputs: 3 * STRIP_SLOTS,
      outputChannelCount: Array.from({ length: 3 * STRIP_SLOTS }, () => 2),
      // Comme l'entrée native : stéréo explicite, un mono copié à gauche et à droite.
      channelCount: 2,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
      processorOptions,
    });
    nodes.push(node);
    free.set(
      node,
      Array.from({ length: STRIP_SLOTS }, (_, k) => STRIP_SLOTS - 1 - k),
    );
    return node;
  };
  const take = (): { node: AudioWorkletNode; slot: number } => {
    for (const [node, slots] of free) {
      const slot = slots.pop();
      if (slot !== undefined) return { node, slot };
    }
    const node = open();
    const slot = free.get(node)?.pop() ?? 0;
    return { node, slot };
  };

  const create: StripFactory = (ctx2, kind, options = {}) => {
    // Un programme protégé n'a aucun traitement : rien à porter.
    if (kind === "broadcast") return createChannelStrip(ctx2, kind, options);
    assertAllowed(kind, "gain");
    const { node, slot } = take();
    const post = (param: number, target: number, tau: number) => {
      const event: StripEvent = [slot, param, target, tau, ctx.currentTime];
      // Le port d'un nœud n'a pas d'origine cible (ce n'est pas `window.postMessage`).
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      node.port.postMessage(event);
    };
    post(STRIP_OPEN, 0, 0);
    const input = ctx.createGain();
    input.connect(node, 0, slot);
    const tap = (output: number) => {
      const g = ctx.createGain();
      node.connect(g, 3 * slot + output);
      return g;
    };
    const taps = [tap(0), tap(1), tap(2)] as const;
    let disposed = false;
    return stripControls(ctx, kind, options, {
      input,
      taps,
      ramp: (name, target, tau = RAMP_TAU_S) => {
        post(STRIP_PARAMS.indexOf(name), target, tau);
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        input.disconnect();
        for (const [o, g] of taps.entries()) node.disconnect(g, 3 * slot + o);
        post(STRIP_CLOSE, 0, 0);
        free.get(node)?.push(slot);
      },
    });
  };
  return { nodes, create };
}

/** Une banque par contexte, pour {@link createWasmChannelStrip}. */
const banks = new WeakMap<BaseAudioContext, Promise<IStripBank>>();

/**
 * Une tranche WebAssembly, sur la banque de ce contexte (créée au premier
 * appel) : plusieurs tranches partagent ses nœuds.
 * @throws si `AudioWorklet` manque ou si le module est refusé.
 */
export async function createWasmChannelStrip(
  ctx: BaseAudioContext,
  kind: SourceKind,
  wasm: ArrayBuffer,
  options: IChannelStripOptions = {},
): Promise<IChannelStrip> {
  let bank = banks.get(ctx);
  if (bank === undefined) {
    bank = createStripBank(ctx, wasm);
    banks.set(ctx, bank);
  }
  return (await bank).create(ctx, kind, options);
}

/** Ce que les réglages d'une tranche pilotent. */
interface IStripIo {
  input: AudioNode;
  taps: readonly [AudioNode, AudioNode, AudioNode];
  /**
   * `rampTo()` de la tranche native, en événement pour le module : tenir la
   * valeur à l'instant présent, puis approcher `target` avec la constante de
   * temps `tau` (0 : valeur posée).
   */
  ramp: (name: StripParam, target: number, tau?: number) => void;
  dispose: () => void;
}

/** Les réglages de la tranche native, traduits en rampes du module. */
function stripControls(
  ctx: BaseAudioContext,
  kind: SourceKind,
  options: IChannelStripOptions,
  io: IStripIo,
): IChannelStrip {
  const { ramp } = io;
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

  const setFader = () => {
    ramp(
      "fader",
      dbToGain(settings.gainDb + (settings.dialogue ? DIALOGUE.trimDb : 0)),
    );
  };
  const setSides = () => {
    ramp(
      "sideGain",
      settings.mono ? 0 : settings.dialogue ? dbToGain(DIALOGUE.sideDb) : 1,
      CROSSFADE_TAU_S,
    );
  };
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
    input: io.input,
    preFader: io.taps[0],
    postFader: io.taps[1],
    output: io.taps[2],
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
    dispose: io.dispose,
  };
  return strip;
}
