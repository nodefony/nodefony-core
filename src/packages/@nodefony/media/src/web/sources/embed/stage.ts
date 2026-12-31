/**
 * La scène : la page qui porte le lecteur officiel, seul, et capture son
 * propre onglet. Chargée à la demande par `mountEmbedStage`.
 *
 * Avant l'accord : le lecteur, et dessous (jamais dessus) une barre qui dit
 * quoi faire. Après : le lecteur seul remplit la page — l'onglet capturé EST
 * le lecteur, sans recadrage.
 *
 * La capture (W3C Screen Capture) est demandée DANS le clic de « Démarrer » :
 * ce geste est aussi celui que le navigateur exige pour une lecture avec son.
 */
import { isSourceError } from "../types";
import { readRequest, STAGE_PORT } from "./port";
import type { IStagePort, StageEvent } from "./port";
import type {
  IEmbedFault,
  IEmbedPlayer,
  IEmbedProviderEntry,
  IEmbedStatus,
} from "./types";

/** Les textes de la scène, montrés à la personne. */
export interface IEmbedStageTexts {
  /** La barre, avant l'accord. */
  readonly steps: string;
  /** Le bouton qui demande le partage de l'onglet. */
  readonly start: string;
  /** Pendant la demande du navigateur. */
  readonly asking: string;
  /** La page a été ouverte sans demande, ou sans console. */
  readonly orphan: string;
  /** Le lecteur ne s'est pas monté ; suivi de la raison. */
  readonly failed: string;
}
const TEXTS: IEmbedStageTexts = {
  steps:
    "Cliquez « Démarrer », puis autorisez le partage de CET onglet, avec son son. Laissez cette fenêtre ouverte : elle peut passer derrière.",
  start: "Démarrer",
  asking: "Répondez à la question du navigateur…",
  orphan: "Cette page s'ouvre depuis la console, par « + Source ».",
  failed: "Le lecteur ne s'est pas chargé",
};

/** Réglages de `mountEmbedStage`, dans la page de la scène. */
export interface IEmbedStageOptions {
  /** Les mêmes que ceux du pilote. */
  readonly providers: readonly IEmbedProviderEntry[];
  /** Où monter, qu'elle remplit ; absent : la page entière (`document.body`). */
  readonly root?: HTMLElement | undefined;
  /** À changer ou à traduire ; le reste vient des textes français. */
  readonly texts?: Partial<IEmbedStageTexts> | undefined;
}
/** La scène montée. */
export interface IEmbedStage {
  /** Rend tout : le lecteur, la capture, ce qui a été posé dans `root`. */
  readonly close: () => void;
}

/** Ce que la norme ajoute à `getDisplayMedia` et que `lib.dom` ne décrit pas encore. */
interface IDisplayAsk extends DisplayMediaStreamOptions {
  /** W3C Screen Capture : proposer d'abord l'onglet courant. */
  readonly preferCurrentTab: boolean;
  readonly selfBrowserSurface: "include" | "exclude";
  readonly surfaceSwitching: "include" | "exclude";
  readonly monitorTypeSurfaces: "include" | "exclude";
}
interface ICaptureDevices {
  getDisplayMedia(options: IDisplayAsk): Promise<MediaStream>;
  /** W3C Capture Handle : ce que l'onglet dit de lui à qui le capture. */
  setCaptureHandleConfig?: (config: {
    handle: string;
    permittedOrigins: string[];
  }) => void;
}
interface IHandledTrack {
  getCaptureHandle: () => { handle?: string } | null;
}
const hasHandle = (track: object): track is IHandledTrack =>
  "getCaptureHandle" in track && typeof track.getCaptureHandle === "function";

/**
 * Le son de l'onglet tel qu'il est : stéréo, sans traitement (mesuré : par
 * défaut il arrive en mono, filtré par l'annulation d'écho), et coupé dans
 * l'onglet — on ne l'entend qu'une fois, par la console.
 */
const AUDIO: MediaTrackConstraints & {
  readonly suppressLocalAudioPlayback: boolean;
} = {
  suppressLocalAudioPlayback: true,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 2,
};
/** Au plus : sans borne, le navigateur agrandit l'image de l'onglet (mesuré). */
const VIDEO: MediaTrackConstraints = {
  width: { max: 1920 },
  height: { max: 1080 },
  frameRate: { max: 30 },
};

const isWindow = (v: unknown): v is Window =>
  typeof v === "object" && v !== null && "postMessage" in v && "closed" in v;

const IDLE: IEmbedStatus = {
  state: "idle",
  positionS: null,
  durationS: null,
  live: null,
  title: null,
  ad: null,
};

export async function mountStage(
  options: IEmbedStageOptions,
): Promise<IEmbedStage> {
  const texts = { ...TEXTS, ...options.texts };
  const frame = document.createElement("div");
  frame.style.cssText =
    // Sans `root`, la page entière, quelles que soient ses marges.
    (options.root === undefined
      ? "position:fixed;inset:0;"
      : "width:100%;height:100%;") +
    "display:flex;flex-direction:column;min-height:0;background:#000;color:#e8edf6;font:14px/1.4 system-ui,sans-serif";
  const box = document.createElement("div");
  box.style.cssText = "flex:1;min-height:0;position:relative";
  const bar = document.createElement("div");
  bar.style.cssText =
    "display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;padding:10px 14px;background:#0f1626;border-top:1px solid #3a4c6b";
  const said = document.createElement("p");
  said.style.cssText = "flex:1 1 220px;margin:0";
  said.setAttribute("role", "status");
  bar.append(said);
  frame.append(box, bar);
  (options.root ?? document.body).append(frame);

  const request = readRequest(location.search);
  // La fenêtre qui a ouvert celle-ci : d'un autre domaine d'exécution, `instanceof` n'y voit rien.
  const opener: unknown = window.opener;
  const desk = isWindow(opener) ? opener : null;
  const entry = options.providers.find((p) => p.name === request?.provider);
  if (request === null || desk === null || entry === undefined) {
    said.textContent = texts.orphan;
    return {
      close: () => {
        frame.remove();
      },
    };
  }

  const runs = new Set<(event: StageEvent) => void>();
  const tell = (event: StageEvent): void => {
    for (const run of runs)
      try {
        run(event);
      } catch {
        // L'écouteur est dans la console : fermée, son appel échoue, rien à rattraper ici.
      }
  };
  let player: IEmbedPlayer | null = null;
  let fault: IEmbedFault | null = null;
  let stream: MediaStream | null = null;
  // Un objet, pas une variable : il change pendant les attentes, ce que l'analyse de types ne suit pas.
  const life = { gone: false };
  const port: IStagePort = {
    token: request.token,
    get stream() {
      return stream;
    },
    get status() {
      return player?.status() ?? IDLE;
    },
    get fault() {
      return fault;
    },
    controls: {
      get play() {
        return player?.play ?? null;
      },
      get pause() {
        return player?.pause ?? null;
      },
      get seek() {
        return player?.seek ?? null;
      },
      get load() {
        return player?.load ?? null;
      },
    },
    listen(run) {
      runs.add(run);
      return () => {
        runs.delete(run);
      };
    },
  };

  const close = (): void => {
    if (life.gone) return;
    life.gone = true;
    clearInterval(watch);
    removeEventListener("pagehide", leave);
    tell({ type: "leaving" });
    runs.clear();
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
    player?.destroy();
    player = null;
    Reflect.deleteProperty(window, STAGE_PORT);
    frame.remove();
  };
  const leave = (): void => {
    close();
  };
  // La console est partie (fermée, rechargée) : la scène ne reste pas seule.
  const watch = setInterval(() => {
    if (desk.closed) {
      close();
      window.close();
    }
  }, 1000);
  addEventListener("pagehide", leave);

  let provider;
  try {
    provider = await entry.load();
    document.title = entry.label;
    box.style.minWidth = `${String(provider.minSize.width)}px`;
    box.style.minHeight = `${String(provider.minSize.height)}px`;
    player = await provider.mount(request.media, box, (event) => {
      if (life.gone) return;
      if (event.type === "fault") fault = event.fault;
      tell({ type: event.type });
    });
  } catch (e) {
    said.textContent = `${texts.failed} : ${isSourceError(e) || e instanceof Error ? e.message : "erreur"}`;
    // La console attend le port : elle n'en aura pas, et la personne lit pourquoi ici.
    return { close };
  }
  // Fermée pendant le chargement du lecteur : il ne reste pas.
  if (life.gone) {
    player.destroy();
    player = null;
    return { close };
  }

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = texts.start;
  button.style.cssText =
    "min-height:44px;padding:8px 22px;color:#0a0f1c;background:#ffc66d;border:0;border-radius:8px;font:700 15px system-ui,sans-serif;cursor:pointer";
  said.textContent = texts.steps;
  bar.append(button);

  const refuse = (
    why: "declined" | "surface" | "browser",
    message: string,
  ): void => {
    said.textContent = message;
    tell({ type: "refused", why, message });
  };
  button.addEventListener("click", () => {
    if (stream !== null || button.disabled || life.gone) return;
    button.disabled = true;
    said.textContent = texts.asking;
    if (!("mediaDevices" in navigator)) {
      refuse("browser", "ce navigateur ne sait pas partager un onglet");
      return;
    }
    const media: MediaDevices & ICaptureDevices = navigator.mediaDevices;
    if (!("getDisplayMedia" in media)) {
      refuse("browser", "ce navigateur ne sait pas partager un onglet");
      return;
    }
    let handled = false;
    try {
      if (media.setCaptureHandleConfig !== undefined) {
        media.setCaptureHandleConfig({
          handle: request.token,
          permittedOrigins: [location.origin],
        });
        handled = true;
      }
    } catch {
      // Sans poignée, l'onglet choisi se reconnaît à son type seulement.
    }
    // Appelé DANS le clic (activation, HTML « transient activation »).
    media
      .getDisplayMedia({
        video: VIDEO,
        audio: AUDIO,
        preferCurrentTab: true,
        selfBrowserSurface: "include",
        surfaceSwitching: "exclude",
        monitorTypeSurfaces: "exclude",
      })
      .then(
        (got) => {
          const view = got.getVideoTracks().at(0);
          const wrong =
            view?.getSettings().displaySurface !== "browser" ||
            // La poignée posée par cette page n'est pas celle de l'onglet capturé : c'en est un AUTRE.
            (handled &&
              hasHandle(view) &&
              view.getCaptureHandle()?.handle !== request.token);
          if (life.gone || wrong) {
            for (const t of got.getTracks()) t.stop();
            if (!life.gone)
              refuse(
                "surface",
                "il faut partager CET onglet, pas un autre : recommencez depuis la console",
              );
            return;
          }
          stream = got;
          // Le lecteur seul, plein cadre : c'est lui que l'onglet capturé montre.
          bar.remove();
          try {
            player?.play?.();
          } catch {
            // La lecture se lance alors dans le lecteur, à la main.
          }
          tell({ type: "captured" });
        },
        (e: unknown) => {
          if (life.gone) return;
          refuse(
            "declined",
            e instanceof DOMException && e.name === "NotAllowedError"
              ? "partage refusé : recommencez depuis la console"
              : `le partage n'a pas démarré : ${e instanceof Error ? e.message : "erreur"}`,
          );
        },
      );
  });

  Reflect.set(window, STAGE_PORT, port);
  desk.postMessage({ [STAGE_PORT]: request.token }, location.origin);
  button.focus();
  return { close };
}
