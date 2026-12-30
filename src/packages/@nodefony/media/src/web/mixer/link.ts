/**
 * Ce que la page du mélangeur dit à son cœur, où qu'il soit (Worker ou sur
 * place) — des types seulement : le cœur sur place (`local.ts`) se charge à
 * part, seulement si le Worker ne démarre pas.
 */
import type { IArmedEnd, ISwitcherState, ITake } from "../../switcher/switcher";
import type { ITransitionSpec } from "../../switcher/transitions";
import type { Fault } from "../../switcher/watchdog";
import type { MixerGesture } from "./core";
import type { IGeneratedImage } from "./generated";
import type { IMixerStats } from "./protocol";

/** Ce que la page dit au cœur, où qu'il soit. */
export interface IEngineLink {
  readonly inWorker: boolean;
  readonly api: "webgl2" | "webgl1";
  add(id: string, watched: boolean): void;
  preview(canvas: HTMLCanvasElement | null): Promise<boolean>;
  remove(id: string): void;
  /** L'image générée d'une source, faite là où tourne le cœur ; `null` : plus d'image générée. */
  generate(id: string, image: IGeneratedImage | null): void;
  /** `when` : voir `IMixerCore.frame` (une image datée d'avance). */
  frame(
    id: string,
    frame: VideoFrame,
    at: number,
    when: number | undefined,
  ): void;
  gesture(g: MixerGesture): void;
  /** Ajoute une transition ; `null`, ou la raison du refus. */
  define(kind: string, spec: ITransitionSpec): Promise<string | null>;
  /** La droite du temps de régie, `perfMs` sur l'horloge de la page. */
  clock(perfMs: number, regieS: number, rate: number): void;
  /** La page lit-elle les sorties, et les répétitions ? */
  /** `joined` : un abonné de plus, à qui ressortir l'image tenue. */
  want(on: boolean, repeats: boolean, joined?: boolean): void;
  /** Un canal direct vers un autre fil (`output.pipe`), désigné par `n`. */
  pipe(n: number, port: MessagePort, repeats: boolean): void;
  unpipe(n: number): void;
  stats(): Promise<IMixerStats | null>;
  stop(): void;
}

export interface IEngineIo {
  state(s: ISwitcherState): void;
  take(t: ITake): void;
  armed(e: IArmedEnd): void;
  fault(id: string, fault: Fault): void;
  /** Une image de sortie, datée sur l'horloge de la page (ms). */
  output(frame: VideoFrame, at: number, repeat: boolean): void;
}
