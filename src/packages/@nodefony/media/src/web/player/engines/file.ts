/**
 * L'adaptateur `file` (ADR `0035-media-lecteur-generique.md`, D7) : un FICHIER (MP4…)
 * que la `<video>` lit elle-même (`src`, déplacements par plages HTTP,
 * RFC 9110 §14) — rien à démultiplexer pour l'image et le son. Erreurs,
 * départ à un instant et position : ceux du HLS natif, la même `<video>`.
 *
 * Ses sous-titres, que le navigateur ne montre pas, sont lus par un module
 * chargé À LA DEMANDE (`../fileText`, avec le lecteur MP4 et la source HTTP
 * à plages) : une page HLS n'en charge rien.
 */
import type { IFileText, IFileTextOptions } from "../fileText";
import type { IEngineHost, IStreamEngine } from "../StreamEngine";
import { createNativeEngine } from "./native";

/** Le module des sous-titres d'un fichier, chargé à la demande. */
export interface IFileTextModule {
  /** Lit les sous-titres du fichier `url` et les pose sur `video`. */
  readFileTexts(
    video: HTMLVideoElement,
    url: string,
    options: IFileTextOptions,
  ): IFileText;
}

/** Réglages du moteur de fichiers. */
export interface IFileEngineOptions {
  /** Lire les sous-titres du fichier ; `true` par défaut. */
  readonly texts?: boolean | undefined;
  /** Charger le module des sous-titres autrement (tests) ; `import("../fileText")` par défaut. */
  readonly loadTexts?: (() => Promise<IFileTextModule>) | undefined;
}

/**
 * Le moteur des fichiers (`src` de la `<video>`) et de leurs sous-titres.
 * `createPlayer` le choisit pour une source qui n'est pas du HLS.
 */
export function createFileEngine(
  video: HTMLVideoElement,
  host: IEngineHost,
  options: IFileEngineOptions = {},
): IStreamEngine {
  const native = createNativeEngine(video, host);
  let texts: IFileText | null = null;
  /** Chaque chargement en compte un : un module arrivé après le suivant est ignoré. */
  let loads = 0;
  /** Le choix de sous-titres : retenu d'un chargement à l'autre. */
  let wanted: string | null | undefined;
  const unload = (): void => {
    loads++;
    texts?.stop();
    texts = null;
    native.unload();
  };
  return {
    ...native,
    kind: "file",
    load(request) {
      unload();
      host.texts([], null);
      wanted = request.text;
      native.load(request);
      if (options.texts === false) return;
      const load = loads;
      void (options.loadTexts ?? (() => import("../fileText")))().then(
        (module) => {
          if (load === loads)
            texts = module.readFileTexts(video, request.url, {
              select: wanted,
              report: (list, selected) => host.texts(list, selected),
            });
          return undefined;
        },
        () => host.texts([], null),
      );
    },
    unload,
    selectText(id) {
      wanted = id;
      texts?.select(id);
    },
    destroy() {
      unload();
      native.destroy();
    },
  };
}
