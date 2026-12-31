/**
 * L'adaptateur `native` : le HLS natif de Safari et de l'iPhone. Il charge
 * lui-même les segments : on ne peut rien ajouter à leurs requêtes (ni
 * `entry`, ni `at`) — Safari arrive pile sur la cible sans segment réparé
 * (mesuré, ADR `0035-media-lecteur-generique.md`). Pas de pistes son exposées : la
 * piste par défaut du manifeste.
 */
import type { IEngineHost, IStreamEngine } from "../StreamEngine";
import { PlayerError } from "../types";

/** `MediaError.MEDIA_ERR_DECODE`, en clair : la constante n'existe pas sans DOM. */
const MEDIA_ERR_DECODE = 3;
/** Marge sous le bord du direct, en secondes. */
const LIVE_SLACK_S = 3;

/**
 * Le moteur HLS natif sur `video`, sans pistes son ni qualités. `createPlayer`
 * le choisit là où ni MSE ni MMS n'existent.
 */
export function createNativeEngine(
  video: HTMLVideoElement,
  host: IEngineHost,
): IStreamEngine {
  let pendingSeek: (() => void) | null = null;
  const onError = (): void => {
    if (!video.hasAttribute("src")) return;
    const code = video.error?.code ?? 0;
    host.fatal(
      code === MEDIA_ERR_DECODE
        ? new PlayerError(
            "decode",
            "le décodeur refuse le flux",
            `media:${code}`,
          )
        : new PlayerError("network", "lecture interrompue", `media:${code}`),
    );
  };
  const unload = (): void => {
    if (pendingSeek !== null)
      video.removeEventListener("loadedmetadata", pendingSeek);
    pendingSeek = null;
    if (!video.hasAttribute("src")) return;
    video.removeAttribute("src");
    video.load();
  };
  video.addEventListener("error", onError);
  // Le HLS natif ne dit rien de ses segments : la liste lue, puis l'image prête.
  video.addEventListener("loadedmetadata", () => host.stage("manifest"));
  video.addEventListener("loadeddata", () => host.stage("buffered"));
  return {
    kind: "native",
    load(request) {
      unload();
      host.tracks([], null);
      if (request.startS > 0) {
        const seek = (): void => {
          pendingSeek = null;
          video.currentTime = request.startS;
        };
        pendingSeek = seek;
        video.addEventListener("loadedmetadata", seek, { once: true });
      }
      video.src = request.url;
    },
    unload,
    seek(t) {
      video.currentTime = t;
    },
    // 3 s en deçà du bord, comme le lecteur du direct : au bord exact, Safari attend.
    liveEdge() {
      const s = video.seekable;
      const last = s.length - 1;
      return last < 0
        ? null
        : Math.max(s.start(last), s.end(last) - LIVE_SLACK_S);
    },
    latency() {
      const s = video.seekable;
      if (s.length === 0) return null;
      // Avant sa première liste, Safari donne au direct une fin INFINIE.
      const late = s.end(s.length - 1) - video.currentTime;
      return Number.isFinite(late) ? Math.max(0, late) : null;
    },
    bitrate: () => null,
    // Le lecteur d'Apple ne se laisse pas arrêter sans vider la vidéo.
    suspend: () => undefined,
    // Aucune piste exposée (`host.tracks([])`) : rien à basculer.
    selectAudio: () => undefined,
    selectLevel: () => undefined,
    selectText: () => undefined,
    nextSegment: () => null,
    destroy() {
      unload();
      video.removeEventListener("error", onError);
    },
  };
}
