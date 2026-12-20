/**
 * Les images générées du mélangeur (ADR `0034-media-contrat.md`, D19) : la mire,
 * faite LÀ OÙ TOURNE LE CŒUR (son Worker, ou la page en repli) — la page n'en
 * décrit que l'allure ; aucune image ne fait le trajet page → Worker.
 *
 * Ce fichier ET le calcul (`media/generate`) forment un morceau chargé à la
 * demande (`host.ts`) : un mélangeur sans mire n'en charge rien.
 *
 * Une image par source, faite une fois et gardée ; le cœur
 * en reçoit une COPIE DE LA POIGNÉE (`clone()` : mêmes points, aucune copie)
 * quand il en a besoin, et la ferme comme toute image de source :
 * - à sa naissance (texture, écran PRÊT, ou antenne) ;
 * - quand elle devient PRÊTE (l'écran PRÊT la montre) ;
 * - quand elle redevient l'antenne SEULE — sans transition ni noir : son
 *   image passe alors telle quelle (passage direct), sans le GPU. Pendant une
 *   transition ou un fondu, elle est dessinée depuis sa texture : le RGB du
 *   dessin écrête le PLUGE −2 % et les sous-motifs `*5`/`*6`, comme tout
 *   mélange — attendu (D19, banc « mire »).
 * Rien par image : une mire immobile ne fait aucune sortie (l'enregistreur
 * tient la dernière, ou le cœur la répète pour qui veut les répétitions).
 */
import { colorBars } from "../../generate/bars";
import { pluge } from "../../generate/pluge";
import type { IColorBarsLook } from "../../generate/look";
import type { ISwitcherState } from "../../switcher/switcher";

/** Une image générée, telle que la page la décrit au cœur (elle passe d'un fil à l'autre). */
export type IGeneratedImage =
  /** La mire de barres (`colorBars`, `media/generate`), à la taille de la sortie, 8 bits. */
  | { readonly type: "bars"; readonly look: IColorBarsLook }
  /** Le PLUGE d'UIT-R BT.814-4 (`pluge`), le réglage d'un écran. */
  | { readonly type: "pluge" };

/** Les images générées d'un cœur. */
export interface IGeneratedSources {
  /** L'image générée d'une source ; `null` : elle n'en a plus (retirée, ou passée à une autre source). */
  set(id: string, image: IGeneratedImage | null): void;
  /** L'état de la régie a changé : l'image va à qui en a besoin. */
  state(
    s: Pick<
      ISwitcherState,
      "program" | "preview" | "position" | "autoSince" | "black" | "toBlack"
    >,
  ): void;
  /**
   * L'image de `id` maintenant, si elle en a une (l'écran PRÊT vient d'être
   * branché, un lecteur arrive) ; rend vrai si `id` est une source générée
   * dont l'image est faite.
   */
  refresh(id: string | null): boolean;
  stop(): void;
}

export interface IGeneratedIo<F> {
  /** Fait l'image (une fois par réglage). */
  make(image: IGeneratedImage): Promise<F>;
  clone(frame: F): F;
  close(frame: F): void;
  /** Au cœur : il la ferme. */
  push(id: string, frame: F): void;
  /** L'image n'a pas pu être faite. */
  fail(id: string, error: unknown): void;
}

export function generatedSources<F>(io: IGeneratedIo<F>): IGeneratedSources {
  const made = new Map<string, F>();
  /** La demande en cours de chaque source : une image faite pour une demande dépassée est jetée. */
  const asked = new Map<string, number>();
  let serial = 0;
  let stopped = false;
  let lastClean: string | null = null;
  let lastPreview: string | null = null;
  /**
   * Les copies dues, données au cœur HORS du changement d'état qui les
   * demande (il est en plein geste) : une tâche par lot, posée une fois.
   */
  const due = new Set<string>();
  let scheduled = false;
  const flush = (): void => {
    scheduled = false;
    if (!stopped)
      for (const id of due) {
        const frame = made.get(id);
        if (frame !== undefined) io.push(id, io.clone(frame));
      }
    due.clear();
  };
  const want = (id: string): void => {
    if (!made.has(id)) return;
    due.add(id);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(flush);
  };
  const drop = (id: string): void => {
    const frame = made.get(id);
    if (frame !== undefined) io.close(frame);
    made.delete(id);
    due.delete(id);
  };
  return {
    set(id, image) {
      if (stopped) return;
      drop(id);
      if (image === null) {
        asked.delete(id);
        return;
      }
      const n = ++serial;
      asked.set(id, n);
      io.make(image).then(
        (frame) => {
          if (stopped || asked.get(id) !== n) {
            io.close(frame);
            return;
          }
          made.set(id, frame);
          io.push(id, io.clone(frame));
        },
        (error: unknown) => {
          if (!stopped && asked.get(id) === n) io.fail(id, error);
        },
      );
    },
    state(s) {
      const clean =
        s.program !== null &&
        s.position === 0 &&
        Number.isNaN(s.autoSince) &&
        s.black === 0 &&
        !s.toBlack
          ? s.program
          : null;
      if (clean !== lastClean) {
        lastClean = clean;
        if (clean !== null) want(clean);
      }
      if (s.preview !== lastPreview) {
        lastPreview = s.preview;
        if (s.preview !== null) want(s.preview);
      }
    },
    refresh(id) {
      if (id === null) return false;
      want(id);
      return made.has(id);
    },
    stop() {
      stopped = true;
      for (const frame of made.values()) io.close(frame);
      made.clear();
      due.clear();
      asked.clear();
    },
  };
}

/**
 * Le `make` du navigateur : la mire à la taille de la sortie, en I420 8 bits
 * BT.709 plage réduite — l'image d'une `VideoFrame` faite de ses plans
 * (W3C WebCodecs, `VideoFrameBufferInit`) ; l'encodeur reçoit ces codes tels
 * quels en passage direct. 8 bits : la profondeur de l'antenne [A].
 */
export const barsFrame =
  (width: number, height: number) =>
  async (image: IGeneratedImage): Promise<VideoFrame> => {
    // Une promesse pour le contrat de `make` ; le calcul, ici, est sur place.
    await Promise.resolve();
    const img =
      image.type === "pluge"
        ? pluge({ width, height, bits: 8 })
        : colorBars({ ...image.look, width, height, bits: 8 });
    return new VideoFrame(img.data, {
      format: "I420",
      codedWidth: img.width,
      codedHeight: img.height,
      timestamp: 0,
      layout: [...img.layout],
      colorSpace: img.colorSpace,
    });
  };

/**
 * Les images générées d'un cœur du navigateur (`host.ts`), câblées ici —
 * dans le morceau chargé à la demande, pas dans le Worker.
 */
export const browserGenerated = (
  width: number,
  height: number,
  push: (id: string, frame: VideoFrame) => void,
  fail: (id: string) => void,
): IGeneratedSources =>
  generatedSources<VideoFrame>({
    make: barsFrame(width, height),
    clone: (frame) => frame.clone(),
    close: (frame) => frame.close(),
    push,
    fail,
  });
