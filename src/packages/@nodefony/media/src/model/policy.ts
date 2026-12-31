/**
 * Ce que chaque `kind` autorise — epic §5, table « Le type de source décide du
 * traitement ». Politique des préréglages, pas contrainte du moteur.
 *
 * Trois traitements ne figurent PAS dans l'epic et sont ajoutés ici pour le
 * lecteur TV (à porter à l'ADR #624) :
 *  - `insert` : correcteur et dynamique de PROGRAMME (dialogue, nuit,
 *    coupe-bas). L'epic §3 les classe « hors périmètre (sauf préréglage voix
 *    master) » et n'interdit à `music` que le « compresseur voix » ;
 *  - `channels` : conversion de canaux (bouton mono), que l'epic n'interdit
 *    nommément qu'à `broadcast` ;
 *  - `loudness` : mesure LUFS et normalisation, exclues par l'epic §11.
 *
 * Sous-ticket 4 (console) — deux précisions, à porter aussi à l'ADR :
 *  - `pan` : la balance gauche/droite de la tranche (epic §3 « tranche : mute,
 *    fader, pan », §10 `ch.pan(-0.4)`). Ce n'est PAS la spatialisation
 *    (`spatial`, HRTF, réservée à `voice`) : `music` y a droit ;
 *  - `voice` reçoit `insert` et `channels` : l'epic ne lui interdit rien
 *    (« Interdit : — »), §10 appelle `ch.mono(true)` sur une voix, et le
 *    coupe-bas est le premier geste d'une tranche voix.
 *
 * `broadcast` — ÉCART à l'epic §5 (« tout traitement interdit : 0 dB »),
 * décidé à l'écoute et à porter à l'ADR : un programme protégé garde son
 * NIVEAU réglable, jamais de TRAITEMENT.
 *  - `fader` (le niveau dans le mix) et `mute` lui sont permis : sans eux, on
 *    ne peut pas le MIXER avec le reste. À 0 dB — le défaut — sa sortie reste
 *    identique à son entrée ;
 *  - `gain` (le trim d'entrée), `insert`, `channels`, `pan`, `spatial`,
 *    `normalize` restent interdits : ils TRANSFORMERAIENT le programme.
 * D'où deux traitements distincts : `gain` = gain d'entrée, `fader` = niveau
 * de la tranche dans le mix.
 *
 * Spatialisation (ADR D14, nodefony-core#1098) — trois traitements distincts :
 *  - `placement` : la place d'une tranche sur N enceintes, par des GAINS
 *    seuls (VBAP) — le `pan` étendu à N enceintes. Permis à `voice` et `music` ;
 *  - `upmix` : la diffusion d'une tranche stéréo sur les enceintes autres que
 *    la paire avant (`matrix`, `all`). `music` seule : une voix se PLACE ;
 *  - `spatial` : le rendu binaural (HRTF, loi de distance) — il TRANSFORME le
 *    signal (filtrage par la tête, retard entre les oreilles) : `voice` seule.
 */
import type { SourceKind } from "./types";

/**
 * Ce qu'on peut vouloir faire à une source ; {@link POLICY} dit à quel type de
 * source c'est permis.
 */
export type Treatment =
  | "gain"
  | "fader"
  | "mute"
  | "level"
  | "speech"
  | "spatial"
  | "voicePreset"
  | "ducking"
  | "noiseReduction"
  | "voiceCompressor"
  | "insert"
  | "channels"
  | "pan"
  | "placement"
  | "upmix"
  | "loudness"
  | "normalize";

const MEASURES: readonly Treatment[] = ["level", "loudness"];

/**
 * Les traitements permis à chaque type de source. Pour une question simple,
 * {@link allows}.
 */
export const POLICY: Readonly<Record<SourceKind, readonly Treatment[]>> =
  Object.freeze({
    voice: [
      ...MEASURES,
      "gain",
      "fader",
      "mute",
      "speech",
      "spatial",
      "voicePreset",
      "insert",
      "channels",
      "pan",
      "placement",
    ],
    music: [
      ...MEASURES,
      "gain",
      "fader",
      "mute",
      "ducking",
      "insert",
      "channels",
      "pan",
      "placement",
      "upmix",
      "normalize",
    ],
    // Programme protégé : la mesure, et son NIVEAU dans le mix (fader, mute).
    // Aucun traitement : ni gain d'entrée, ni insert, ni conversion de
    // canaux, ni balance, ni placement, ni diffusion, ni spatialisation, ni
    // ducking, ni normalisation.
    broadcast: [...MEASURES, "fader", "mute"],
  });

/**
 * Ce traitement est-il permis à ce type de source ? À demander AVANT d'offrir
 * un réglage : la console lève {@link MediaPolicyError} sur ce qui ne l'est
 * pas.
 */
export function allows(kind: SourceKind, treatment: Treatment): boolean {
  return POLICY[kind].includes(treatment);
}

/**
 * Un traitement que le type de la source interdit ({@link POLICY}), ou que ses
 * canaux ne permettent pas.
 */
export class MediaPolicyError extends Error {
  /** Le type de la source refusée. */
  readonly kind: SourceKind;
  /** Le traitement refusé. */
  readonly treatment: Treatment;
  /** `channels` : refusé parce que la source a N canaux, pas pour son `kind` (ADR D21, point 3). */
  constructor(kind: SourceKind, treatment: Treatment, channels?: number) {
    super(
      `traitement « ${treatment} » interdit sur une source ${kind}${channels === undefined ? "" : ` à ${channels} canaux`}`,
    );
    this.name = "MediaPolicyError";
    this.kind = kind;
    this.treatment = treatment;
  }
}

/** Lève {@link MediaPolicyError} si le traitement est interdit à ce `kind`. */
export function assertAllowed(kind: SourceKind, treatment: Treatment): void {
  if (!allows(kind, treatment)) throw new MediaPolicyError(kind, treatment);
}
