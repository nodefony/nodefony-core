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
 */
import type { SourceKind } from "./types";

export type Treatment =
  | "gain"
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
  | "loudness"
  | "normalize";

const MEASURES: readonly Treatment[] = ["level", "loudness"];

export const POLICY: Readonly<Record<SourceKind, readonly Treatment[]>> =
  Object.freeze({
    voice: [
      ...MEASURES,
      "gain",
      "mute",
      "speech",
      "spatial",
      "voicePreset",
      "insert",
      "channels",
      "pan",
    ],
    music: [
      ...MEASURES,
      "gain",
      "mute",
      "ducking",
      "insert",
      "channels",
      "pan",
      "normalize",
    ],
    // « tout traitement » interdit : 0 dB, ni spatialisation, ni ducking, ni
    // conversion de canaux. Seule la mesure, qui ne touche pas au son.
    broadcast: [...MEASURES],
  });

export function allows(kind: SourceKind, treatment: Treatment): boolean {
  return POLICY[kind].includes(treatment);
}

export class MediaPolicyError extends Error {
  readonly kind: SourceKind;
  readonly treatment: Treatment;
  constructor(kind: SourceKind, treatment: Treatment) {
    super(`traitement « ${treatment} » interdit sur une source ${kind}`);
    this.name = "MediaPolicyError";
    this.kind = kind;
    this.treatment = treatment;
  }
}

/** Lève {@link MediaPolicyError} si le traitement est interdit à ce `kind`. */
export function assertAllowed(kind: SourceKind, treatment: Treatment): void {
  if (!allows(kind, treatment)) throw new MediaPolicyError(kind, treatment);
}
