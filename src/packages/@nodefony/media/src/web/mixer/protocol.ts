/**
 * Les messages entre la page et le Worker du mélangeur (`mixer.worker.ts`).
 * Les images passent TRANSFÉRÉES (la poignée, pas les pixels) ; les instants
 * sont en ms depuis l'époque Unix (`performance.timeOrigin + now()`), seule
 * horloge que la page et le Worker partagent.
 */
import type { IArmedEnd, ISwitcherState, ITake } from "../../switcher/switcher";
import type { ITransitionSpec } from "../../switcher/transitions";
import type { Fault } from "../../switcher/watchdog";
import type { IMixerCoreOptions, IMixerCoreStats, MixerGesture } from "./core";
import type { IGeneratedImage } from "./generated";

/** Ce que le mélangeur a fait : le cœur, et le coût de ses images (ms, médianes). */
export interface IMixerStats extends IMixerCoreStats {
  /** Le dessin (envoi des images au GPU compris). */
  readonly drawMs: number | null;
  /**
   * L'image de sortie, le temps qu'elle prend au fil du mélangeur : la
   * `VideoFrame` tirée du canvas (Safari 27.2 la relit sur-le-champ, 9 à
   * 13 ms à 1080p ; Chrome 158 la laisse sur le GPU, 0,1 ms ; mesuré le
   * 2026-12-13), ou celle de la source en passage direct (aucune copie).
   */
  readonly outputMs: number | null;
  /** Images de sources hors écran envoyées au GPU (une par seconde, la texture reste fraîche). */
  readonly warmed: number;
  /** Le trajet d'une image de source, de la page au cœur. */
  readonly inMs: number | null;
  /** Images de source fermées dans la page, le cœur en retard. */
  readonly pageDropped: number;
  /** Images de sortie fermées faute de place dans un canal direct (`output.pipe`). */
  readonly pipeDropped: number;
}

export type ToMixer =
  | {
      readonly t: "start";
      readonly canvas: OffscreenCanvas;
      readonly options: IMixerCoreOptions;
      readonly webgl1: boolean;
      /** Le canvas est celui de la page, qui MONTRE l'antenne. */
      readonly shown: boolean;
    }
  | { readonly t: "add"; readonly id: string; readonly watched: boolean }
  /** L'écran PRÊT : un canvas de la page transféré, ou `null` (débranché). */
  | { readonly t: "preview"; readonly canvas: OffscreenCanvas | null }
  | { readonly t: "remove"; readonly id: string }
  /** L'image générée d'une source (la mire, D19), faite par le Worker ; `null` : plus d'image générée. */
  | {
      readonly t: "generate";
      readonly id: string;
      readonly image: IGeneratedImage | null;
    }
  | {
      readonly t: "frame";
      readonly id: string;
      readonly frame: VideoFrame;
      readonly at: number;
      /** Envoyée à (ms, époque) : le trajet de la page au cœur. */
      readonly sent: number;
      /** Une image datée d'avance (`IMixerCore.frame`) : son instant de régie (s), ou NaN. */
      readonly when: number | undefined;
    }
  | {
      readonly t: "gesture";
      readonly n: number;
      readonly gesture: MixerGesture;
    }
  | {
      readonly t: "define";
      readonly kind: string;
      readonly spec: ITransitionSpec;
    }
  | { readonly t: "stats"; readonly n: number }
  /** La droite du temps de régie (`IMixerCore.clock`), `at` en ms d'époque. */
  | {
      readonly t: "clock";
      readonly at: number;
      readonly regieS: number;
      readonly rate: number;
    }
  /** La page lit-elle les images de sortie ? Sinon, aucune n'est tirée du canvas. */
  | {
      readonly t: "want";
      readonly on: boolean;
      readonly repeats: boolean;
      /** Un abonné de plus : il reçoit l'image tenue (`renew`). */
      readonly joined?: boolean;
    }
  /** Un canal direct vers un autre fil (`output.pipe`), désigné par `n`. */
  | {
      readonly t: "pipe";
      readonly n: number;
      readonly port: MessagePort;
      readonly repeats: boolean;
    }
  | { readonly t: "unpipe"; readonly n: number }
  /** La page a reçu une image de sortie (le Worker en tient le compte en route). */
  | { readonly t: "got" }
  | { readonly t: "stop" };

export type FromMixer =
  | { readonly t: "ready"; readonly api: "webgl2" | "webgl1" }
  | { readonly t: "refused"; readonly reason: string }
  | { readonly t: "state"; readonly state: ISwitcherState }
  | { readonly t: "take"; readonly take: ITake }
  /** La fin d'un geste armé (ADR D18). */
  | { readonly t: "armed"; readonly e: IArmedEnd }
  | { readonly t: "done"; readonly n: number; readonly ok: boolean }
  /** Une image de source est arrivée au cœur (la page en tient le compte en route). */
  | { readonly t: "took"; readonly id: string }
  | {
      readonly t: "stats";
      readonly n: number;
      /** `pageDropped` est compté dans la page. */
      readonly stats: Omit<IMixerStats, "pageDropped">;
    }
  | {
      readonly t: "output";
      readonly frame: VideoFrame;
      readonly at: number;
      /** Une case comblée : aux abonnés qui veulent les répétitions. */
      readonly repeat: boolean;
    }
  /** Une source surveillée entre en défaut, ou en sort. */
  | { readonly t: "fault"; readonly id: string; readonly fault: Fault }
  /** Une transition ajoutée (`null`), ou la raison de son refus — dans l'ordre des demandes. */
  | { readonly t: "defined"; readonly refusal: string | null }
  /** Un contexte WebGL perdu est revenu, sans ses textures : redonner les images. */
  | { readonly t: "restored" }
  /** L'écran PRÊT a-t-il pu être branché ? */
  | { readonly t: "previewed"; readonly ok: boolean };

/** Un message à étiquette `t` (le seul contrôle : il vient de notre propre fil). */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- `T` dit l'union à laquelle le message est rendu
export const tagged = <T extends { readonly t: string }>(m: unknown): m is T =>
  typeof m === "object" && m !== null && "t" in m && typeof m.t === "string";
