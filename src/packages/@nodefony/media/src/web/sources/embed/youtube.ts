/**
 * Le fournisseur YouTube du pilote `embed` : le lecteur embarqué officiel,
 * piloté par l'IFrame Player API
 * (<https://developers.google.com/youtube/iframe_api_reference>). Chargé à la
 * demande.
 *
 * Rien n'est retiré ni ajouté au lecteur : ses commandes, sa publicité et sa
 * marque restent. Les seuls paramètres posés sont ceux de l'API
 * (`enablejsapi`, `origin`), la lecture en ligne (`playsinline`) et le début
 * demandé (`start`).
 */
import { SourceError } from "../types";
import type { SourceLoss } from "../types";
import type { EmbedPlayerState, IEmbedMedia, IEmbedProvider } from "./types";

const ORIGIN = "https://www.youtube.com";
const HOSTS: ReadonlySet<string> = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "www.youtube-nocookie.com",
]);
const ID = /^[\w-]{11}$/u;
/** Les chemins qui portent l'identifiant : `/live/ID`, `/shorts/ID`, `/embed/ID`, `/v/ID`. */
const PATH = /^\/(?:live|shorts|embed|v)\/([^/?#]+)/u;

/** « 90 », « 90s », « 1m30s », « 1h2m3s » : des secondes ; `null` : illisible. */
const seconds = (text: string | null): number | null => {
  if (text === null || text === "") return null;
  if (/^\d+$/u.test(text)) return Number(text);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/u.exec(text);
  if (m === null) return null;
  const [, h = "0", min = "0", s = "0"] = m;
  return Number(h) * 3600 + Number(min) * 60 + Number(s);
};

/** L'adresse d'une vidéo, d'un direct ou d'un short, sous toutes ses formes publiques. */
export function parseYoutube(text: string): IEmbedMedia | null {
  const raw = text.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/iu.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  let id: string | null | undefined;
  if (host === "youtu.be") id = url.pathname.split("/")[1];
  else if (!HOSTS.has(host)) return null;
  else if (url.pathname === "/watch") id = url.searchParams.get("v");
  else id = PATH.exec(url.pathname)?.[1];
  if (id === null || id === undefined || !ID.test(id)) return null;
  const hash = new URLSearchParams(url.hash.slice(1));
  return {
    id,
    startS:
      seconds(url.searchParams.get("t")) ??
      seconds(url.searchParams.get("start")) ??
      seconds(hash.get("t")),
  };
}

/** Ce que l'IFrame Player API donne, pour ce qu'on en prend. */
interface IYoutubePlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  loadVideoById(options: { videoId: string; startSeconds?: number }): void;
  getPlayerState(): number;
  getCurrentTime(): number;
  getDuration(): number;
  destroy(): void;
}
interface IYoutubeApi {
  Player: new (
    frame: HTMLIFrameElement,
    options: {
      events: {
        onReady: () => void;
        onStateChange: () => void;
        onError: (event: { data: number }) => void;
      };
    },
  ) => IYoutubePlayer;
}
const isApi = (v: unknown): v is IYoutubeApi =>
  typeof v === "object" &&
  v !== null &&
  "Player" in v &&
  typeof v.Player === "function";
const apiNow = (): IYoutubeApi | null => {
  const yt: unknown = Reflect.get(window, "YT");
  return isApi(yt) ? yt : null;
};

const API_MS = 20_000;
let loading: Promise<IYoutubeApi> | null = null;
/** Le script de l'API, une fois par page. Il appelle `onYouTubeIframeAPIReady` quand il est prêt. */
const api = (): Promise<IYoutubeApi> =>
  (loading ??= new Promise<IYoutubeApi>((resolve, reject) => {
    const ready = apiNow();
    if (ready !== null) {
      resolve(ready);
      return;
    }
    const fail = (): void => {
      loading = null;
      script.remove();
      reject(
        new SourceError("network", "l'API du lecteur YouTube ne se charge pas"),
      );
    };
    const timer = setTimeout(fail, API_MS);
    const before: unknown = Reflect.get(window, "onYouTubeIframeAPIReady");
    Reflect.set(window, "onYouTubeIframeAPIReady", () => {
      clearTimeout(timer);
      if (typeof before === "function") Reflect.apply(before, window, []);
      const now = apiNow();
      if (now === null) fail();
      else resolve(now);
    });
    const script = document.createElement("script");
    script.src = `${ORIGIN}/iframe_api`;
    script.addEventListener("error", () => {
      clearTimeout(timer);
      fail();
    });
    document.head.append(script);
  }));

/** Les états de l'API : −1 pas commencée, 0 finie, 1 lecture, 2 pause, 3 tampon, 5 en attente. */
const STATES: Readonly<Record<number, EmbedPlayerState>> = {
  0: "ended",
  1: "playing",
  2: "paused",
  3: "buffering",
};
/** Les erreurs de l'API (`onError`), et ce que la console en retient. */
const FAULTS: Readonly<Record<number, readonly [SourceLoss, string]>> = {
  2: ["format", "identifiant de vidéo refusé par YouTube"],
  5: ["format", "cette vidéo ne se lit pas dans le lecteur embarqué"],
  100: ["gone", "vidéo retirée ou privée"],
  101: ["origin", "le propriétaire de la vidéo interdit de l'embarquer"],
  150: ["origin", "le propriétaire de la vidéo interdit de l'embarquer"],
  153: ["origin", "YouTube n'a pas reçu l'adresse de cette page (Referer)"],
};

export const youtube: IEmbedProvider = {
  frameOrigins: [ORIGIN],
  // Required Minimum Functionality : « at least 200px by 200px ».
  minSize: { width: 200, height: 200 },
  parse: parseYoutube,
  async mount(media, box, tell) {
    const frame = document.createElement("iframe");
    const query = new URLSearchParams({
      enablejsapi: "1",
      playsinline: "1",
      origin: location.origin,
    });
    if (media.startS !== null)
      query.set("start", String(Math.floor(media.startS)));
    frame.src = `${ORIGIN}/embed/${encodeURIComponent(media.id)}?${query.toString()}`;
    // YouTube exige l'adresse de la page (erreur 153 sans elle) et recommande cette politique.
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.allow = "autoplay; encrypted-media; picture-in-picture";
    frame.title = "Lecteur YouTube";
    frame.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;border:0";
    box.append(frame);
    let player: IYoutubePlayer;
    try {
      const { Player } = await api();
      player = await new Promise<IYoutubePlayer>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new SourceError("network", "le lecteur YouTube ne répond pas"),
          );
        }, API_MS);
        const made = new Player(frame, {
          events: {
            onReady: () => {
              clearTimeout(timer);
              resolve(made);
            },
            onStateChange: () => {
              // Une lecture qui repart efface l'erreur d'avant.
              if (made.getPlayerState() === 1)
                tell({ type: "fault", fault: null });
              tell({ type: "status" });
            },
            onError: ({ data }) => {
              const [loss, message] = FAULTS[data] ?? [
                "format",
                "erreur du lecteur YouTube",
              ];
              tell({
                type: "fault",
                fault: { code: String(data), loss, message },
              });
            },
          },
        });
      });
    } catch (e) {
      frame.remove();
      throw e;
    }
    const duration = (): number | null => {
      const d = player.getDuration();
      return Number.isFinite(d) && d > 0 ? d : null;
    };
    return {
      status: () => ({
        state: STATES[player.getPlayerState()] ?? "idle",
        positionS: player.getCurrentTime(),
        durationS: duration(),
        // L'API ne dit pas si c'est un direct.
        live: null,
        title: null,
        ad: null,
      }),
      play: () => {
        player.playVideo();
      },
      pause: () => {
        player.pauseVideo();
      },
      seek: (to) => {
        player.seekTo(to, true);
      },
      load: (next) => {
        player.loadVideoById({
          videoId: next.id,
          ...(next.startS === null ? {} : { startSeconds: next.startS }),
        });
      },
      destroy: () => {
        try {
          player.destroy();
        } finally {
          frame.remove();
        }
      },
    };
  },
};
