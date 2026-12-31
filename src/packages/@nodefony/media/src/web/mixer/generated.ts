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
 * - quand elle devient PRÊTE (l'écran PRÊT la montre), seule ou dans une
 *   composition ;
 * - quand elle redevient l'antenne SEULE — sans transition ni noir : son
 *   image passe alors telle quelle (passage direct), sans le GPU. Pendant une
 *   transition ou un fondu, elle est dessinée depuis sa texture : le RGB du
 *   dessin écrête le PLUGE −2 % et les sous-motifs `*5`/`*6`, comme tout
 *   mélange — attendu (D19, banc « mire »).
 * Rien par image : une mire immobile ne fait aucune sortie (l'enregistreur
 * tient la dernière, ou le cœur la répète pour qui veut les répétitions).
 *
 * L'AMORCE (`countdown`, D19 étape 5) est la seule qui bouge : « 10 » et
 * l'identification à l'arrêt ; lancée (`zeroS`), un chiffre par seconde
 * jusqu'à 3, UNE case de blanc à `zeroS − 2` (le flash, UER R 37), puis le
 * noir (UER R 49, Table 2 : 2 s de noir). Chaque image est donnée au cœur
 * {@link LEAD_S} D'AVANCE avec SON instant de régie : le cœur la sert à sa
 * case, comme l'image d'un fichier (D18) — aucun minuteur ne décide d'une
 * case. Une image par seconde, un réveil par seconde ; au plus trois images
 * gardées par le cœur (« 3 », le flash et le noir ; il en garde quatre).
 */
import { colorBars } from "../../generate/bars";
import { pluge } from "../../generate/pluge";
import type { IColorBarsLook } from "../../generate/look";
import {
  LEADER_FLASH_S,
  LEADER_LAST_DIGIT,
  LEADER_S,
} from "../../generate/lineup";
import type { ISwitcherState } from "../../switcher/switcher";

/** Une image générée, telle que la page la décrit au cœur (elle passe d'un fil à l'autre). */
export type IGeneratedImage =
  /** La mire de barres (`colorBars`, `media/generate`), à la taille de la sortie, 8 bits. */
  | { readonly type: "bars"; readonly look: IColorBarsLook }
  /** Le PLUGE d'UIT-R BT.814-4 (`pluge`), le réglage d'un écran. */
  | { readonly type: "pluge" }
  /** L'amorce : l'horloge de décompte, son flash et son noir. */
  | {
      readonly type: "countdown";
      /** L'instant du 0 (s de régie) ; NaN : à l'arrêt, l'image d'attente (« 10 » et l'identification). */
      readonly zeroS: number;
      /**
       * Le même instant sur l'horloge du cœur (ms) : il sert seulement à
       * PRÉPARER les images à temps ; leur case vient de `zeroS`.
       */
      readonly zeroAtMs: number;
      /** Cadence de la sortie (i/s) : le flash dure une case. */
      readonly fps: number;
      /** L'identification, sous le cercle ; vide : aucune. */
      readonly ident: string;
    };

type ILeaderImage = Extract<IGeneratedImage, { type: "countdown" }>;

/** Un pas de l'amorce : le chiffre montré, de {@link LEADER_S} à {@link LEADER_LAST_DIGIT} ; puis le flash, puis le noir. */
export const LEADER_FLASH_STEP = LEADER_LAST_DIGIT - 1;
export const LEADER_BLACK_STEP = LEADER_LAST_DIGIT - 2;
/** L'avance (s) avec laquelle une image de l'amorce est faite et donnée au cœur. */
export const LEAD_S = 1.5;
/** À moins de ça (s) d'un changement d'image, l'amorce ne redonne rien : le cœur tient déjà la bonne, à la case près. */
const NEAR_S = 0.1;

/** Les images générées d'un cœur. */
export interface IGeneratedSources {
  /** L'image générée d'une source ; `null` : elle n'en a plus (retirée, ou passée à une autre source). */
  set(id: string, image: IGeneratedImage | null): void;
  /** L'état de la régie a changé : l'image va à qui en a besoin. */
  state(
    s: Pick<
      ISwitcherState,
      | "program"
      | "preview"
      | "scenes"
      | "position"
      | "autoSince"
      | "black"
      | "toBlack"
    >,
  ): void;
  /**
   * L'image de `id` maintenant, si elle en a une (l'écran PRÊT vient d'être
   * branché, un lecteur arrive) ; rend vrai si `id` est une source générée
   * dont l'image est faite. Une composition : l'image de chacune des siennes.
   */
  refresh(id: string | null): boolean;
  stop(): void;
}

export interface IGeneratedIo<F> {
  /** Fait l'image (une fois par réglage) ; `step` : le pas d'une amorce ({@link LEADER_S}, son image d'attente, sans lui). */
  make(image: IGeneratedImage, step?: number): Promise<F>;
  clone(frame: F): F;
  close(frame: F): void;
  /**
   * Au cœur : il la ferme. `when` : son instant de régie (s) — à venir, le
   * cœur la garde jusqu'à sa case ; NaN : vue maintenant, et ce qu'il
   * gardait d'avance pour cette source est retiré. `at` : le même instant
   * sur l'horloge du cœur (ms), pour un cœur sans temps de régie ; sans
   * lui, maintenant.
   */
  push(id: string, frame: F, when?: number, at?: number): void;
  /** L'horloge du cœur (ms), celle de `zeroAtMs`. */
  now(): number;
  /** Un réveil dans `ms` ; rend de quoi l'annuler. */
  later(fn: () => void, ms: number): () => void;
  /** L'image n'a pas pu être faite. */
  fail(id: string, error: unknown): void;
}

/** Une amorce lancée : ses images tenues tant qu'elles peuvent resservir, son réveil. */
interface IRun<F> {
  readonly zeroAt: number;
  readonly rate: number;
  readonly frames: Map<number, F>;
  cancel: (() => void) | null;
}

export function generatedSources<F>(io: IGeneratedIo<F>): IGeneratedSources {
  const made = new Map<string, F>();
  const runs = new Map<string, IRun<F>>();
  /** La demande en cours de chaque source : une image faite pour une demande dépassée est jetée. */
  const asked = new Map<string, number>();
  let serial = 0;
  let stopped = false;
  let lastClean: string | null = null;
  let lastPreview: string | null = null;
  let scenes: ISwitcherState["scenes"] = new Map();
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
        const frame = current(id);
        if (frame !== undefined) io.push(id, io.clone(frame));
      }
    due.clear();
  };
  /** L'image à redonner : celle de la source ; d'une amorce lancée, celle de l'instant. */
  const current = (id: string): F | undefined => {
    const run = runs.get(id);
    if (run === undefined) return made.get(id);
    const left = (run.zeroAt - io.now()) / 1000;
    if (left >= LEADER_S - 1 + NEAR_S) return made.get(id);
    if (
      left > LEADER_FLASH_S - 2 * NEAR_S &&
      Math.abs(left - Math.round(left)) < NEAR_S
    )
      return undefined;
    return run.frames.get(
      left > LEADER_FLASH_S
        ? Math.ceil(left)
        : left > LEADER_FLASH_S - 1 / run.rate
          ? LEADER_FLASH_STEP
          : LEADER_BLACK_STEP,
    );
  };
  /**
   * Le réveil du pas `step` d'une amorce, {@link LEAD_S} avant sa case : son
   * image faite, gardée et donnée avec son instant ; celle d'il y a trois
   * pas, sortie de l'antenne depuis une seconde, fermée.
   */
  const roll = (
    id: string,
    image: ILeaderImage,
    n: number,
    run: IRun<F>,
    step: number,
  ): void => {
    const put = async (k: number, when: number): Promise<void> => {
      let frame: F;
      try {
        frame = await io.make(image, k);
      } catch (error) {
        if (!stopped && asked.get(id) === n) io.fail(id, error);
        return;
      }
      if (stopped || asked.get(id) !== n) {
        io.close(frame);
        return;
      }
      run.frames.set(k, frame);
      io.push(
        id,
        io.clone(frame),
        when,
        run.zeroAt + (when - image.zeroS) * 1000,
      );
    };
    const free = (keep: number): void => {
      for (const [k, frame] of run.frames)
        if (k > keep) {
          io.close(frame);
          run.frames.delete(k);
        }
    };
    const wake = (fn: () => void, leftS: number): void => {
      run.cancel = io.later(
        () => {
          run.cancel = null;
          fn();
        },
        Math.max(0, run.zeroAt - leftS * 1000 - io.now()),
      );
    };
    // Un pas déjà passé ne se rattrape pas : le suivant.
    while (step > LEADER_FLASH_STEP && run.zeroAt - step * 1000 <= io.now())
      step--;
    wake(() => {
      free(step + 2);
      if (step > LEADER_FLASH_STEP) {
        void put(step, image.zeroS - step);
        roll(id, image, n, run, step - 1);
        return;
      }
      // Le flash et le noir, dans l'ordre de leurs cases.
      void put(step, image.zeroS - LEADER_FLASH_S).then(() =>
        put(LEADER_BLACK_STEP, image.zeroS - LEADER_FLASH_S + 1 / run.rate),
      );
      // Le noir à l'antenne : lui seul reste tenu.
      wake(() => free(LEADER_BLACK_STEP), LEADER_FLASH_S - 1);
    }, step + LEAD_S);
  };
  const want = (id: string): void => {
    if (!made.has(id)) return;
    due.add(id);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(flush);
  };
  /** `id`, et si c'est une composition, chacune de ses sources. */
  const wantShown = (id: string | null): void => {
    if (id === null) return;
    want(id);
    for (const l of scenes.get(id) ?? []) if (l.source !== null) want(l.source);
  };
  const drop = (id: string): void => {
    const frame = made.get(id);
    if (frame !== undefined) io.close(frame);
    made.delete(id);
    due.delete(id);
    const run = runs.get(id);
    if (run === undefined) return;
    run.cancel?.();
    for (const f of run.frames.values()) io.close(f);
    runs.delete(id);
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
          if (image.type !== "countdown") {
            io.push(id, io.clone(frame));
            return;
          }
          // Ce que le cœur gardait d'une amorce d'avant est retiré.
          io.push(id, io.clone(frame), Number.NaN);
          if (Number.isNaN(image.zeroS)) return;
          const run: IRun<F> = {
            zeroAt: image.zeroAtMs,
            rate: image.fps,
            frames: new Map(),
            cancel: null,
          };
          runs.set(id, run);
          roll(id, image, n, run, LEADER_S - 1);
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
      const was = scenes;
      scenes = s.scenes;
      const moved = (id: string | null): boolean =>
        id !== null && was.get(id) !== scenes.get(id);
      if (clean !== lastClean || moved(clean)) {
        lastClean = clean;
        wantShown(clean);
      }
      if (s.preview !== lastPreview || moved(s.preview)) {
        lastPreview = s.preview;
        wantShown(s.preview);
      }
    },
    refresh(id) {
      if (id === null) return false;
      wantShown(id);
      return made.has(id);
    },
    stop() {
      stopped = true;
      for (const id of made.keys()) drop(id);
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
  async (image: IGeneratedImage, step = LEADER_S): Promise<VideoFrame> => {
    // Une promesse pour le contrat de `make` ; le calcul, ici, est sur place.
    await Promise.resolve();
    if (image.type === "countdown")
      return leaderFrame(width, height, image, step);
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

/** Le canvas de l'horloge de l'amorce, fait au premier chiffre et réutilisé. */
let clock: OffscreenCanvas | null = null;

/**
 * Une image de l'amorce. Le flash et le noir : des aplats I420 8 bits BT.709
 * plage réduite (Y 235 / Y 16, chroma 128), exacts en passage direct. Un
 * chiffre : le cercle, le chiffre et l'identification en blanc sur noir, dans
 * un canvas (le RGB y suffit : ni sous-noir ni sur-blanc), police sans
 * empattement du système [A].
 */
function leaderFrame(
  width: number,
  height: number,
  image: ILeaderImage,
  step: number,
): VideoFrame {
  if (step <= LEADER_FLASH_STEP) {
    const luma = width * height;
    const data = new Uint8Array(luma * 1.5).fill(128);
    data.fill(step === LEADER_FLASH_STEP ? 235 : 16, 0, luma);
    return new VideoFrame(data, {
      format: "I420",
      codedWidth: width,
      codedHeight: height,
      timestamp: 0,
      layout: [
        { offset: 0, stride: width },
        { offset: luma, stride: width / 2 },
        { offset: luma * 1.25, stride: width / 2 },
      ],
      colorSpace: {
        primaries: "bt709",
        transfer: "bt709",
        matrix: "bt709",
        fullRange: false,
      },
    });
  }
  if (clock?.width !== width || clock.height !== height)
    clock = new OffscreenCanvas(width, height);
  const g = clock.getContext("2d");
  if (g === null) throw new Error("canvas 2D");
  g.fillStyle = "#000";
  g.fillRect(0, 0, width, height);
  g.fillStyle = g.strokeStyle = "#fff";
  g.lineWidth = height / 90;
  g.beginPath();
  g.arc(width / 2, height * 0.45, height * 0.3, 0, 2 * Math.PI);
  g.stroke();
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = `bold ${String(Math.round(height * 0.34))}px sans-serif`;
  g.fillText(String(step), width / 2, height * 0.47);
  if (image.ident !== "") {
    g.font = `${String(Math.round(height * 0.06))}px sans-serif`;
    g.fillText(image.ident, width / 2, height * 0.88, width * 0.9);
  }
  return new VideoFrame(clock, { timestamp: 0 });
}

/**
 * Les images générées d'un cœur du navigateur (`host.ts`), câblées ici —
 * dans le morceau chargé à la demande, pas dans le Worker.
 */
export const browserGenerated = (
  width: number,
  height: number,
  push: (id: string, frame: VideoFrame, when?: number, at?: number) => void,
  fail: (id: string) => void,
  now: () => number,
): IGeneratedSources =>
  generatedSources<VideoFrame>({
    make: barsFrame(width, height),
    clone: (frame) => frame.clone(),
    close: (frame) => frame.close(),
    push,
    fail,
    now,
    later(fn, ms) {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
  });
