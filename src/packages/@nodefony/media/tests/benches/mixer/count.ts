// Compter les `VideoFrame` OUVERTES d'un fil (banc seulement : la lib n'en
// porte rien). Une image retenue tient un tampon de son décodeur.

export interface IFrameCount {
  /** Les images ouvertes maintenant. */
  open(): number;
  /** Une image arrivée d'un autre fil (ni construite ni copiée ici). */
  keep(frame: VideoFrame): void;
}

/**
 * Compte chaque image construite ou copiée (`clone`) dans CE fil, tant
 * qu'elle n'est ni fermée ni partie vers un autre fil. À poser AVANT de créer
 * ce qu'on mesure.
 */
export function countFrames(): IFrameCount {
  const live = new Set<VideoFrame>();
  const Native = VideoFrame;
  /** Une image fermée, ou partie vers un autre fil, n'a plus de format (W3C WebCodecs §9.4). */
  const open = (): number => {
    for (const f of live) if (f.format === null) live.delete(f);
    return live.size;
  };
  const keep = (made: unknown): VideoFrame => {
    if (!(made instanceof Native)) throw new TypeError("pas une VideoFrame");
    if (live.size >= 256) open();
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
  return {
    open,
    keep(frame) {
      keep(frame);
    },
  };
}

/** Ce que le double du Worker (`count.worker.ts`) répond. */
const isCount = (m: unknown): m is { t: "bench-open"; n: number } =>
  typeof m === "object" &&
  m !== null &&
  "t" in m &&
  m.t === "bench-open" &&
  "n" in m &&
  typeof m.n === "number";

/**
 * Le Worker du mélangeur (son nom : `nodefony-mixer`) remplacé par un double
 * qui compte ses images — `make` le crée (`count.worker.ts`, qui charge le
 * vrai). Rend de quoi lui demander son compte : 0 sans Worker, −1 sans
 * réponse en 1 s.
 */
export function countedWorker(make: () => Worker): () => Promise<number> {
  const Native = Worker;
  let mine: Worker | null = null;
  let making = false;
  Reflect.set(
    globalThis,
    "Worker",
    new Proxy(Native, {
      construct(target, args, newTarget): Worker {
        const options: unknown = args[1];
        if (
          !making &&
          typeof options === "object" &&
          options !== null &&
          "name" in options &&
          options.name === "nodefony-mixer"
        ) {
          making = true;
          try {
            mine = make();
          } finally {
            making = false;
          }
          return mine;
        }
        const made: unknown = Reflect.construct(target, args, newTarget);
        if (!(made instanceof Native)) throw new TypeError("pas un Worker");
        return made;
      },
    }),
  );
  return () =>
    new Promise((resolve) => {
      const worker = mine;
      if (worker === null) {
        resolve(0);
        return;
      }
      const done = (n: number): void => {
        clearTimeout(none);
        worker.removeEventListener("message", on);
        resolve(n);
      };
      const on = (e: MessageEvent<unknown>): void => {
        if (isCount(e.data)) done(e.data.n);
      };
      const none = setTimeout(() => done(-1), 1000);
      worker.addEventListener("message", on);
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `Worker` n'a pas d'origine cible
      worker.postMessage({ t: "bench-open" });
    });
}
