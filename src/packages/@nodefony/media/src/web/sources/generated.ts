/**
 * Les signaux de réglage comme sources (ADR `0034-media-contrat.md`, D19 et D26) :
 * la mire et son son d'alignement, le PLUGE, les bruits. Ici leurs types et
 * leurs pilotes ; le calcul (`signals.ts`) se charge à la demande.
 */
import type { IColorBarsLook } from "../../generate/look";
import { lazyDriver } from "./lazyDriver";
import type {
  IConsoleSource,
  ISourceDriver,
  ISourceImage,
  ITunable,
  SourceTracks,
} from "./types";

/**
 * Le son d'alignement de la mire : `r49` (stéréo, UER R 49), `blits` (5.1,
 * UER Tech 3304 §4.1), `ebu51` et `ebu71` (séquence multicanal, §4.2).
 */
export type BarsSound = "r49" | "blits" | "ebu51" | "ebu71";

/** Les réglages d'une mire et de son son. */
export interface IBarsSettings {
  /** L'allure de la mire (SMPTE RP 219-1, UIT-R BT.471-1). */
  readonly look: IColorBarsLook;
  /** La séquence sonore ; elle décide des canaux. */
  readonly sound: BarsSound;
  /** Le niveau d'alignement, en CRÊTE, fraction de la pleine échelle : 1/8 (UER R 68) ou 1/10 (SMPTE RP 155). */
  readonly crest: number;
}
/** Ce qu'on demande pour ouvrir une mire. */
export interface IBarsAsk {
  /** Nom affiché ; absent : celui du pilote. */
  readonly label?: string | undefined;
  /** Ce qui manque : RP 219-1, son stéréo R 49, crête R 68. */
  readonly settings?: Partial<IBarsSettings> | undefined;
}
/** Une mire de barres et son son d'alignement, réglables à chaud (`tune`). */
export interface IBarsSource extends IConsoleSource, ITunable<IBarsSettings> {
  /** Le son d'alignement, en boucle. */
  readonly sound: SourceTracks;
  /** La mire. */
  readonly image: ISourceImage;
  /** Un signal sans fin ne se déplace pas. */
  readonly transport: null;
}

/** Ce qu'on demande pour ouvrir un PLUGE. */
export interface IPlugeAsk {
  /** Nom affiché ; absent : celui du pilote. */
  readonly label?: string | undefined;
}
/** Le PLUGE (UIT-R BT.814-4) : une image, aucun son. */
export interface IPlugeSource extends IConsoleSource {
  /** Un PLUGE n'a pas de son. */
  readonly sound: null;
  /** Le signal de réglage d'écran. */
  readonly image: ISourceImage;
  /** Une image fixe ne se déplace pas. */
  readonly transport: null;
}

/** Les réglages d'un bruit. */
export interface INoiseSettings {
  /** `pink` : même énergie par octave ; `white` : par hertz. */
  readonly color: "pink" | "white";
  /** Valeur efficace, dBFS : −18 (UER Tech 3276) ou −21,5 (SMPTE ST 2095-1). */
  readonly rmsDbfs: number;
}
/** Ce qu'on demande pour ouvrir un bruit. */
export interface INoiseAsk {
  /** Nom affiché ; absent : celui du pilote. */
  readonly label?: string | undefined;
  /** Ce qui manque : bruit rose à −18 dBFS. */
  readonly settings?: Partial<INoiseSettings> | undefined;
}
/** Un bruit de réglage, sans image, réglable à chaud (`tune`). */
export interface INoiseSource extends IConsoleSource, ITunable<INoiseSettings> {
  /** Le bruit, en boucle. */
  readonly sound: SourceTracks;
  /** Un bruit n'a pas d'image. */
  readonly image: null;
  /** Un signal sans fin ne se déplace pas. */
  readonly transport: null;
}

/** La mire et son son d'alignement ; `label` : le nom du type, à l'écran. */
export const barsDriver = (
  label = "Mire",
): ISourceDriver<IBarsAsk, IBarsSource> =>
  lazyDriver({ label, load: async () => (await import("./signals")).openBars });

/** Le PLUGE : l'image qui règle un écran. */
export const plugeDriver = (
  label = "PLUGE",
): ISourceDriver<IPlugeAsk, IPlugeSource> =>
  lazyDriver({
    label,
    load: async () => (await import("./signals")).openPluge,
  });

/** Le bruit rose ou blanc, mono. */
export const noiseDriver = (
  label = "Bruit",
): ISourceDriver<INoiseAsk, INoiseSource> =>
  lazyDriver({
    label,
    load: async () => (await import("./signals")).openNoise,
  });
