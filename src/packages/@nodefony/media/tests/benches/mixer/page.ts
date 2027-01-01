// Le socle des pages de banc. `R` est ce que lit run.mjs : `ready` (le
// bouton répond), `done`, puis `result` ou `error`.

export interface IBenchState {
  ready: boolean;
  done: boolean;
  result?: unknown;
  error?: string;
  /** La page demande au lanceur de la CACHER (fenêtre réduite, Safari). */
  hide?: boolean;
  /** Où en est la page : dit par le lanceur si le délai est dépassé. */
  step?: string;
}

export const R: IBenchState = { ready: false, done: false };
(globalThis as { R?: IBenchState }).R = R;

export const query = new URLSearchParams(location.search);

export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Dit où en est la page, et depuis quand : lente avant, ou bloquée là ? */
export function step(name: string): void {
  R.step = `${name}, commencée à ${(performance.now() / 1000).toFixed(0)} s`;
}

/** La page visible pendant la mesure ? Cachée, le navigateur peut arrêter ses vidéos. */
export function watchHidden(): () => { pageHidden?: string } {
  let hidden = document.visibilityState === "hidden" ? 1 : 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") hidden++;
  });
  return () =>
    hidden === 0
      ? {}
      : {
          pageHidden: `page cachée ${String(hidden)} fois (${document.visibilityState} à la fin)`,
        };
}

/**
 * Les vidéos de test (générées par run.mjs), lues en boucle et muettes. À
 * appeler AVANT toute autre attente : Safari ne lit que dans le geste du clic.
 */
export async function playVideos(
  ...names: string[]
): Promise<HTMLVideoElement[]> {
  const stage = document.getElementById("stage");
  const videos = names.map((name) => {
    const v = document.createElement("video");
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.src = `/media/${name}`;
    stage?.append(v);
    return v;
  });
  await Promise.all(videos.map((v) => v.play()));
  return videos;
}

/** Un canvas posé sur la page. */
export function stageCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  document.getElementById("stage")?.append(c);
  return c;
}

/** Le départ : au clic (Safari, `?click=1`), sinon tout de suite. */
export function start(run: () => Promise<unknown>): void {
  let started = false;
  const go = (): void => {
    if (started) return;
    started = true;
    void (async () => {
      try {
        R.result = await run();
      } catch (e) {
        R.error = e instanceof Error ? (e.stack ?? e.message) : String(e);
      } finally {
        R.done = true;
      }
    })();
  };
  document.getElementById("go")?.addEventListener("click", go);
  R.ready = true;
  if (!query.has("click")) go();
}
