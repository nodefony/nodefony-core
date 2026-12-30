// Le socle des pages de banc. `R` est ce que lit run.mjs : `ready` (le
// bouton répond), `done`, puis `result` ou `error`.

export interface IBenchState {
  ready: boolean;
  done: boolean;
  result?: unknown;
  error?: string;
}

export const R: IBenchState = { ready: false, done: false };
(globalThis as { R?: IBenchState }).R = R;

export const query = new URLSearchParams(location.search);

export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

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

/**
 * Les `VideoFrame` OUVERTES de la page, comptées : chaque image construite
 * ou copiée (`clone`) ici, tant qu'elle n'est ni fermée ni partie vers un
 * autre fil. Une image retenue
 * tient un tampon de son décodeur. À poser AVANT de créer ce qu'on mesure ;
 * les images faites dans un Worker ne sont pas vues d'ici.
 */
export function countFrames(): () => number {
  const live = new Set<VideoFrame>();
  const Native = VideoFrame;
  /** Une image fermée, ou partie vers un autre fil, n'a plus de format (W3C WebCodecs §9.4). */
  const prune = (): number => {
    for (const f of live) if (f.format === null) live.delete(f);
    return live.size;
  };
  const keep = (made: unknown): VideoFrame => {
    if (!(made instanceof Native)) throw new TypeError("pas une VideoFrame");
    if (live.size >= 256) prune();
    live.add(made);
    return made;
  };
  const clone: unknown = Reflect.get(Native.prototype, "clone");
  if (typeof clone !== "function") throw new TypeError("clone absent");
  Reflect.set(
    Native.prototype,
    "clone",
    function cloneCounted(this: VideoFrame): VideoFrame {
      return keep(Reflect.apply(clone, this, []));
    },
  );
  Reflect.set(
    globalThis,
    "VideoFrame",
    new Proxy(Native, {
      construct: (target, args, newTarget): VideoFrame =>
        keep(Reflect.construct(target, args, newTarget)),
    }),
  );
  return prune;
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
