// Le socle des pages : `R` est ce que lit run.mjs.

export interface ICheck {
  readonly name: string;
  readonly ok: boolean;
  readonly got: unknown;
}

interface IState {
  ready: boolean;
  done: boolean;
  /** Ce que la page demande au lanceur : être cachée, ou revenir. */
  want: "hidden" | "visible" | null;
  step: string;
  checks: ICheck[];
  info: Record<string, unknown>;
  skipped: string | null;
  error: string | null;
}

export const R: IState = {
  ready: false,
  done: false,
  want: null,
  step: "",
  checks: [],
  info: {},
  skipped: null,
  error: null,
};
(globalThis as { R?: IState }).R = R;

/** Non essayable ici : ni réussi, ni échoué. */
export class Skip extends Error {}

export type Case = () => Promise<void>;

/** Un point jugé ; `got` : ce qui a été mesuré. */
export function check(name: string, ok: boolean, got: unknown): void {
  R.checks.push({ name, ok, got });
}

/** Une mesure écrite, jamais jugée. */
export function note(name: string, value: unknown): void {
  R.info[name] = value;
}

export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Attend `ok()` ; faux si le délai passe. */
export async function until(ok: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (!ok()) {
    if (performance.now() > end) return false;
    await wait(20);
  }
  return true;
}

/** Demande au lanceur de cacher la page, ou de la ramener. */
export async function setVisibility(want: "hidden" | "visible"): Promise<void> {
  R.want = want;
  const done = await until(() => document.visibilityState === want, 10_000);
  R.want = null;
  if (!done) throw new Skip(`la page ne devient pas « ${want} » ici`);
}

/** Dépose un fichier que le lanceur relit. */
export async function upload(name: string, body: BodyInit): Promise<void> {
  const r = await fetch(`/upload/${name}`, { method: "PUT", body });
  if (!r.ok) throw new Error(`dépôt de ${name} : ${String(r.status)}`);
}

const stage = (): HTMLElement =>
  document.getElementById("stage") ?? document.body;

export function stageCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  stage().append(canvas);
  return canvas;
}

/** Une `<video>` muette ; à lancer dans le geste du départ (Safari). */
export function stageVideo(name: string): HTMLVideoElement {
  const video = document.createElement("video");
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.src = `/media/${name}`;
  stage().append(video);
  return video;
}

/** Un contexte 2D relu souvent. */
export function reader(
  width: number,
  height: number,
): OffscreenCanvasRenderingContext2D {
  const g = new OffscreenCanvas(width, height).getContext("2d", {
    willReadFrequently: true,
  });
  if (g === null) throw new Error("canvas 2D absent");
  return g;
}

const numbers = reader(640, 360);
/** Le numéro écrit dans une image de `numbered` (20 pavés) ; -1 : illisible. */
export function readNumber(image: CanvasImageSource): number {
  numbers.drawImage(image, 0, 0, 640, 360);
  const { data } = numbers.getImageData(0, 0, 640, 360);
  const bit = (k: number): boolean => {
    const x = 64 + 128 * (k % 5);
    const y = 45 + 90 * Math.floor(k / 5);
    return (data[(y * 640 + x) * 4] ?? 0) > 128;
  };
  let n = 0;
  for (let k = 0; k < 10; k++) {
    if (bit(k) === bit(k + 10)) return -1;
    if (bit(k)) n += 2 ** k;
  }
  return n;
}

/** Le bruit de toutes les pages : des entiers, le même dans chaque moteur. */
export function noise(
  length: number,
  level: number,
  seed: number,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(length);
  let s = seed;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    out[i] = (s / 2_147_483_648 - 1) * level;
  }
  return out;
}

export const db = (gain: number): number =>
  Math.round(200 * Math.log10(Math.max(gain, 1e-15))) / 10;

/** Le départ : au clic (Safari veut un vrai geste), sinon tout de suite. */
export function start(run: Case): void {
  let started = false;
  const go = async (): Promise<void> => {
    if (started) return;
    started = true;
    try {
      await run();
    } catch (e) {
      if (e instanceof Skip) R.skipped = e.message;
      else
        R.error =
          e instanceof Error
            ? `${e.name}: ${e.message}\n${e.stack ?? ""}`
            : String(e);
    }
    R.done = true;
  };
  document.getElementById("go")?.addEventListener("click", () => void go());
  R.ready = true;
  if (!new URLSearchParams(location.search).has("click")) void go();
}
