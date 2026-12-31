/**
 * Le son du lecteur TV : UN moteur, UNE tranche `music`, trois points de
 * mesure. C'est la « couche 3 » de l'epic (§6) à l'échelle d'un lecteur : le
 * composant n'y voit ni bus ni nœud.
 *
 * `kind` : la TV est une source **`music`**, pas `broadcast`. Epic §5 :
 * `music` = « vidéo lue, fichier, instrument » — c'est littéralement un
 * `<video>` lu par le navigateur — et lui sont appliqués « gain, mute,
 * vumètre ». `broadcast` (« apport encodé hors navigateur ») interdit « tout
 * traitement : 0 dB » : ni fader, ni mode nuit, ni mono. Le flux vient bien
 * d'un diffuseur, mais ici c'est le SPECTATEUR qui règle son écoute, pas une
 * régie qui doit le transmettre intact.
 */
import type { BandResolution, IBandLayout } from "../../model/bands";
import { fireMedia } from "../../model/events";
import type { IMediaBus } from "../../model/events";
import type {
  ILoudness,
  IStereoLevel,
  LoudnessStatus,
} from "../../model/types";
import { createChannelStrip } from "./ChannelStrip";
import type { IChannelStrip } from "./ChannelStrip";
import { NEUTRAL_SETTINGS, clampGainDb, normalizerGain } from "./presets";
import type { IStripSettings } from "./presets";
import { MediaRouteError, createAudioEngine } from "../engine/AudioEngine";
import type { IAudioEngine, MediaTransport } from "../engine/AudioEngine";
import type { IAudioSessionOptions } from "../engine/AudioSession";
import { createLevelTap } from "../engine/taps/LevelTap";
import type { ILevelTap } from "../engine/taps/LevelTap";
import {
  createLoudnessTap,
  loadLoudnessWorklet,
} from "../engine/taps/LoudnessTap";
import type { ILoudnessTap } from "../engine/taps/LoudnessTap";
import { createSpectrumTap } from "../engine/taps/SpectrumTap";
import type { ISpectrumTap } from "../engine/taps/SpectrumTap";

/** Où mesurer : avant tout traitement, ou après le fader (ce qu'on entend). */
export type TapPoint = "input" | "output";

/** La finesse des mesures d'un lecteur. */
export interface IMeterOptions {
  /** Fenêtre du vumètre, en échantillons (≥ l'intervalle entre deux lectures). */
  readonly levelFft: number;
  /** Fenêtre du spectre, en échantillons (puissance de 2). */
  readonly spectrumFft: number;
  /** Bandes d'octave ou de tiers d'octave. */
  readonly resolution: BandResolution;
}

/**
 * Le son traité d'UN lecteur : volume, dialogue, nuit, mono, intensité et
 * mesures, sans voir ni bus ni nœud. Pour plusieurs sources, `createConsole`.
 */
export interface IPlayerAudio {
  /** Le moteur ; `engine.session.unlock()` dans un geste, avant `attach`. */
  readonly engine: IAudioEngine;
  /** Les réglages demandés, branché ou non. */
  readonly settings: Readonly<IStripSettings>;
  /** Le son d'un élément traverse la tranche. */
  readonly active: boolean;
  /**
   * Branche le `<video>` (source `music`). Lève `MediaRouteError` (cf le moteur).
   *
   * `sound` : le son de l'élément, décodé à côté (`openLiveAudio`) — sous
   * WebKit, celui d'une `<video>` MSE n'entre pas dans Web Audio (silence).
   * L'élément est alors tu, son volume et son muet suivis.
   */
  attach(
    video: HTMLMediaElement,
    transport: MediaTransport,
    sound?: AudioNode,
  ): void;
  /**
   * Rend l'élément au son direct, sans traitement. Le contexte continue de
   * tourner.
   */
  detach(): void;
  /** L'élément s'en va : retire les mesures et suspend le contexte. */
  release(): Promise<void>;
  /** Ferme tout. DÉFINITIF : un élément déjà branché restera muet. */
  close(): Promise<void>;
  /** Applique des réglages (retenus même si rien n'est encore branché). */
  apply(settings: IStripSettings): void;
  // ── Mesures ──
  /** Pose (ou repose) les points de mesure du vumètre et du spectre. */
  openMeters(options: IMeterOptions): void;
  /** Retire vumètre et spectre : le son n'a jamais été touché, plus rien ne mesure. */
  closeMeters(): void;
  /** Bandes du spectre en cours, ou `null` si les mesures sont fermées. */
  readonly bands: IBandLayout | null;
  /** Niveaux G/D de la SORTIE dans `out` ; `false` si rien à mesurer. */
  levels(out: IStereoLevel): boolean;
  /** Spectre de la SORTIE dans `out` (dBFS efficaces par bande) ; `false` si rien à mesurer. */
  spectrum(out: Float32Array): boolean;
  /** Demande l'affichage des LUFS (panneau ouvert). La normalisation les demande d'elle-même. */
  watchLoudness(on: boolean): void;
  /**
   * Où en est la mesure LUFS ; `failed` : ce navigateur la refuse, le reste
   * marche.
   */
  readonly loudnessStatus: LoudnessStatus;
  /** Dernier relevé LUFS de l'ENTRÉE (objet réutilisé), ou `null`. */
  readonly loudness: ILoudness | null;
  /** Nouvelle chaîne : l'intensité intégrée repart de zéro. */
  newProgram(): void;
  /** Correction d'intensité en place, en dB. */
  readonly normalizationDb: number;
  /** Réduction du compresseur à cet instant, en dB (≤ 0). */
  reduction(): number;
}

/**
 * Ouvre le son traité d'un lecteur. Rien ne s'allume avant
 * `engine.session.unlock()`.
 *
 * @param bus - le centre de notification du service média : y partent
 * `onSessionState`, `onSource`, `onLoudnessStatus`, `onLoudness`,
 * `onNormalization`.
 */
export function createPlayerAudio(
  bus: IMediaBus,
  options: IAudioSessionOptions = {},
): IPlayerAudio {
  const engine = createAudioEngine(bus, options);
  const wanted: IStripSettings = { ...NEUTRAL_SETTINGS };
  let strip: IChannelStrip | null = null;
  let levelTap: ILevelTap | null = null;
  let spectrumTap: ISpectrumTap | null = null;
  let loudnessTap: ILoudnessTap | null = null;
  let loudnessStatus: LoudnessStatus = "off";
  let watching = false;
  let wasActive = false;
  /** Débranche le son décodé à côté de l'élément. */
  let unside: (() => void) | null = null;
  const dropSide = () => {
    unside?.();
    unside = null;
  };
  /** Le son `sound` dans la tranche, à la place de celui de l'élément. */
  const beside = (
    ctx: AudioContext,
    video: HTMLMediaElement,
    sound: AudioNode,
    into: AudioNode,
  ): AudioNode => {
    // L'élément, tiré mais tu : non branché, son image n'avancerait plus.
    const hush = ctx.createGain();
    hush.gain.value = 0;
    hush.connect(ctx.destination);
    const level = ctx.createGain();
    const follow = () => {
      level.gain.value = video.muted ? 0 : video.volume;
    };
    follow();
    video.addEventListener("volumechange", follow);
    sound.connect(level).connect(into);
    unside = () => {
      video.removeEventListener("volumechange", follow);
      sound.disconnect(level);
      level.disconnect();
      hush.disconnect();
    };
    return hush;
  };
  const isActive = () => engine.attached !== null && strip !== null;
  const changed = () => {
    const now = isActive();
    if (now === wasActive) return;
    wasActive = now;
    fireMedia(bus, "onSource", now);
  };
  const setStatus = (status: LoudnessStatus) => {
    if (status === loudnessStatus) return;
    loudnessStatus = status;
    fireMedia(bus, "onLoudnessStatus", status);
  };

  const ensureStrip = (ctx: AudioContext): IChannelStrip => {
    if (strip === null) {
      strip = createChannelStrip(ctx, "music");
      strip.output.connect(ctx.destination);
    }
    return strip;
  };

  const normalize = (reading: ILoudness, blocks: number) => {
    fireMedia(bus, "onLoudness", reading, blocks);
    if (strip === null || !wanted.normalize) return;
    const next = normalizerGain(reading, blocks, strip.trimDb);
    if (next === strip.trimDb) return;
    strip.trim(next);
    fireMedia(bus, "onNormalization", next);
  };

  /** Quelqu'un regarde les LUFS, ou la normalisation s'en sert — et il y a de quoi mesurer. */
  const needsLoudness = () =>
    (watching || wanted.normalize) &&
    strip !== null &&
    engine.attached !== null;
  /** Un chargement du module est en vol : jamais deux à la fois. */
  let loading = false;
  // Relus après une attente : l'analyse de flux les croit figés depuis le test d'avant.
  const currentStrip = (): IChannelStrip | null => strip;
  const currentTap = (): ILoudnessTap | null => loudnessTap;

  /** Retire la mesure d'intensité : plus un relevé ne sera publié. */
  const dropLoudness = () => {
    loudnessTap?.remove();
    loudnessTap = null;
    if (loudnessStatus !== "failed") setStatus("off");
  };

  /** Le worklet tourne si quelqu'un regarde les LUFS ou si la normalisation s'en sert. */
  const syncLoudness = () => {
    const ctx = engine.session.context;
    if (!needsLoudness()) {
      dropLoudness();
      return;
    }
    if (ctx === null || strip === null) return;
    if (loudnessTap !== null || loudnessStatus === "failed") return;
    // Demande retombée puis revenue pendant le chargement : il est toujours en
    // vol, on le reprend au lieu d'en lancer un second (deux processeurs
    // publieraient chaque relevé deux fois, le premier ne serait jamais retiré).
    setStatus("loading");
    if (loading) return;
    loading = true;
    void (async () => {
      let tap: ILoudnessTap;
      try {
        await loadLoudnessWorklet(ctx);
        // La demande a pu tomber pendant le chargement du module : rien à poser.
        // Sinon, le point de mesure est lu MAINTENANT (la tranche d'aujourd'hui).
        const into = currentStrip();
        if (!needsLoudness() || into === null) return;
        tap = await createLoudnessTap(ctx, into.input);
      } catch {
        setStatus("failed");
        return;
      } finally {
        loading = false;
      }
      if (!needsLoudness() || currentTap() !== null) {
        tap.remove();
        return;
      }
      loudnessTap = tap;
      tap.onReading = normalize;
      setStatus("on");
    })();
  };

  const closeMeters = () => {
    levelTap?.remove();
    spectrumTap?.remove();
    levelTap = null;
    spectrumTap = null;
  };

  return {
    engine,
    get settings() {
      return wanted;
    },
    get active() {
      return isActive();
    },
    attach(video, transport, sound) {
      const source = { kind: "music", transport } as const;
      const refusal = engine.refusal(video, source);
      const ctx = engine.session.context;
      if (refusal !== null || ctx === null)
        throw (
          refusal ?? new MediaRouteError("not-running", "contexte audio absent")
        );
      const s = ensureStrip(ctx);
      dropSide();
      engine.attach(
        video,
        source,
        sound === undefined ? s.input : beside(ctx, video, sound, s.input),
      );
      s.apply(wanted);
      syncLoudness();
      changed();
    },
    detach() {
      closeMeters();
      dropSide();
      engine.detach();
      syncLoudness();
      changed();
    },
    async release() {
      closeMeters();
      dropSide();
      dropLoudness();
      await engine.release();
      changed();
    },
    async close() {
      closeMeters();
      dropSide();
      // Un relevé resté en file dans le port ne doit plus rien publier.
      dropLoudness();
      strip = null;
      try {
        await engine.close();
      } finally {
        // Même si le navigateur refuse la fermeture, plus rien ne traverse la tranche.
        changed();
      }
    },
    apply(settings) {
      wanted.dialogue = settings.dialogue;
      wanted.night = settings.night;
      wanted.lowCut = settings.lowCut;
      wanted.mono = settings.mono;
      wanted.normalize = settings.normalize;
      wanted.gainDb = clampGainDb(settings.gainDb);
      strip?.apply(wanted);
      syncLoudness();
    },
    openMeters(o) {
      const ctx = engine.session.context;
      if (ctx === null || strip === null) return;
      closeMeters();
      levelTap = createLevelTap(ctx, strip.output, o.levelFft);
      spectrumTap = createSpectrumTap(ctx, strip.output, {
        resolution: o.resolution,
        fftSize: o.spectrumFft,
      });
    },
    closeMeters,
    get bands() {
      return spectrumTap === null ? null : spectrumTap.layout;
    },
    levels(out) {
      if (levelTap === null || engine.attached === null) return false;
      levelTap.read(out);
      return true;
    },
    spectrum(out) {
      if (spectrumTap === null || engine.attached === null) return false;
      spectrumTap.read(out);
      return true;
    },
    watchLoudness(on) {
      watching = on;
      syncLoudness();
    },
    get loudnessStatus() {
      return loudnessStatus;
    },
    get loudness() {
      return loudnessTap === null ? null : loudnessTap.reading;
    },
    newProgram() {
      loudnessTap?.reset();
    },
    get normalizationDb() {
      return strip === null ? 0 : strip.trimDb;
    },
    reduction() {
      return strip === null ? 0 : strip.reduction();
    },
  };
}
