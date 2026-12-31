/**
 * Le code du pilote `embed` côté console, chargé à la demande : ouvre la
 * scène, attend son flux, en fait une source, et rend tout à la fermeture.
 *
 * Ce qui peut arriver pendant l'ouverture — annulation, scène fermée, page
 * de scène muette, refus du navigateur — passe par UN chemin (`fail`), et la
 * fermeture par un autre (`undo`) : chacun rend tout ce qui a été pris.
 */
import { fromTrack } from "../../mixer/sources";
import { sourceLife } from "../lifecycle";
import { SourceError } from "../types";
import type {
  ISourceHost,
  ISourceImage,
  SourceState,
  SourceTracks,
} from "../types";
import { embedSupported } from "./driver";
import { portOf, stageAddress } from "./port";
import type { IStagePort, StageEvent } from "./port";
import { EmbedError } from "./refusal";
import type {
  IEmbedAsk,
  IEmbedDriverOptions,
  IEmbedMedia,
  IEmbedProvider,
  IEmbedProviderEntry,
  IEmbedSource,
} from "./types";

/** La scène : une fenêtre à elle (pas un onglet de plus), à la taille d'une image 16:9 et de sa barre. */
const FEATURES = "popup,width=960,height=640";
/** À quel rythme on regarde si la scène a été fermée : aucune fenêtre ne le dit à une autre. */
const WATCH_MS = 300;
const STAGE_MS = 20_000;

const imageOf = (track: MediaStreamTrack): ISourceImage => ({
  // Lus à la demande : le lecteur change de taille avec sa fenêtre.
  get width() {
    return track.getSettings().width ?? 0;
  },
  get height() {
    return track.getSettings().height ?? 0;
  },
  get frameRate() {
    return track.getSettings().frameRate ?? null;
  },
  mixer: fromTrack(track),
  screen: { kind: "track", track },
  thumbnail: null,
});

interface IFound {
  /** Ce qu'on sait du site sans son code. */
  readonly site: IEmbedProviderEntry;
  readonly provider: IEmbedProvider;
  readonly media: IEmbedMedia;
}
/** Le premier site qui reconnaît l'adresse, dans l'ordre où ils sont déclarés. */
const recognise = (
  sites: readonly IEmbedProviderEntry[],
  providers: readonly IEmbedProvider[],
  url: string,
): IFound | null => {
  for (const [i, provider] of providers.entries()) {
    const site = sites.at(i);
    const media = provider.parse(url);
    if (site !== undefined && media !== null) return { site, provider, media };
  }
  return null;
};

/** `providers` : le code de chaque site de `options.providers`, dans le même ordre. */
export function openEmbed(
  options: IEmbedDriverOptions,
  providers: readonly IEmbedProvider[],
): (ask: IEmbedAsk, host: ISourceHost) => Promise<IEmbedSource> {
  return async (ask, host) => {
    // ── Dans le geste : rien n'est attendu avant `window.open`. ──
    const found = recognise(options.providers, providers, ask.url);
    if (found === null)
      throw new EmbedError(
        "missing",
        "address",
        "adresse non reconnue : collez l'adresse d'une vidéo ou d'un direct",
      );
    if (!embedSupported())
      throw new EmbedError(
        "unsupported",
        "browser",
        "il faut Chrome ou Edge sur ordinateur : ce navigateur ne capture pas un onglet avec son son",
      );
    const { site, provider } = found;
    const token = crypto.randomUUID();
    const stage = window.open(
      stageAddress(options.stageUrl, location.href, {
        token,
        provider: site.name,
        media: found.media,
      }),
      "_blank",
      FEATURES,
    );
    if (stage === null)
      throw new EmbedError(
        "denied",
        "blocked",
        "la fenêtre du lecteur a été bloquée : autorisez les fenêtres de ce site",
      );

    // ── L'ouverture : tout ce qu'elle prend est rendu par `release`. ──
    let port: IStagePort;
    let stream: MediaStream | null = null;
    let unlisten: (() => void) | null = null;
    let onEvent: (event: StageEvent) => void = () => undefined;
    let onClosed: () => void = () => undefined;
    const watch = setInterval(() => {
      if (stage.closed) onClosed();
    }, WATCH_MS);
    // La console s'en va : sa scène ne reste pas seule à l'écran.
    const onLeave = (): void => {
      stage.close();
    };
    addEventListener("pagehide", onLeave);
    const release = (): void => {
      clearInterval(watch);
      removeEventListener("pagehide", onLeave);
      unlisten?.();
      unlisten = null;
      for (const t of stream?.getTracks() ?? []) t.stop();
      stage.close();
    };

    try {
      port = await new Promise<IStagePort>((resolve, reject) => {
        const done = (): void => {
          clearTimeout(timer);
          removeEventListener("message", onMessage);
          host.signal.removeEventListener("abort", onAbort);
        };
        const fail = (e: SourceError): void => {
          done();
          reject(e);
        };
        const onMessage = (e: MessageEvent<unknown>): void => {
          if (e.source !== stage || e.origin !== location.origin) return;
          const got = portOf(stage, token);
          if (got === null) return;
          done();
          resolve(got);
        };
        const onAbort = (): void => {
          fail(new SourceError("aborted", "ouverture annulée"));
        };
        const timer = setTimeout(() => {
          fail(
            new EmbedError(
              "failed",
              "silent",
              "la page du lecteur n'a pas répondu",
            ),
          );
        }, options.stageTimeoutMs ?? STAGE_MS);
        onClosed = () => {
          fail(closed());
        };
        addEventListener("message", onMessage);
        if (host.signal.aborted) onAbort();
        else host.signal.addEventListener("abort", onAbort);
      });
      const at = port;
      stream = await new Promise<MediaStream>((resolve, reject) => {
        const done = (): void => {
          host.signal.removeEventListener("abort", onAbort);
          onEvent = () => undefined;
        };
        const fail = (e: SourceError): void => {
          done();
          reject(e);
        };
        const taken = (): boolean => {
          if (at.stream === null) return false;
          done();
          resolve(at.stream);
          return true;
        };
        const onAbort = (): void => {
          fail(new SourceError("aborted", "ouverture annulée"));
        };
        onClosed = () => {
          fail(closed());
        };
        onEvent = (event) => {
          if (event.type === "captured") taken();
          else if (event.type === "leaving") fail(closed());
          else if (event.type === "refused")
            fail(
              new EmbedError(
                event.why === "browser" ? "unsupported" : "denied",
                event.why,
                event.message,
              ),
            );
        };
        // La scène peut l'avoir accordée avant qu'on écoute.
        unlisten = at.listen((event) => {
          onEvent(event);
        });
        if (host.signal.aborted) onAbort();
        else if (!taken()) host.signal.addEventListener("abort", onAbort);
      });
    } catch (e) {
      release();
      throw e;
    }

    // ── La source. ──
    const at = port;
    const view = stream.getVideoTracks().at(0);
    if (view?.readyState !== "live") {
      release();
      throw new EmbedError("aborted", "closed", "partage déjà arrêté");
    }
    const ears = stream.getAudioTracks();
    const { context } = host;
    // Un nœud stable, stéréo : ce que l'onglet rend (aucun traitement n'est demandé à la capture).
    const node = context.createGain();
    node.channelCount = 2;
    node.channelCountMode = "explicit";
    let from: AudioNode | null = null;
    try {
      if (ears.length > 0) {
        from = host.input({ stream: new MediaStream(ears) });
        from.connect(node);
      }
    } catch (e) {
      release();
      node.disconnect();
      throw e;
    }
    const sound: SourceTracks | null =
      from === null
        ? null
        : [{ id: "main", label: "Son", lang: null, layout: "stereo", node }];
    const image = imageOf(view);
    let media = found.media;
    let title = at.status.title;

    const life = sourceLife(() => {
      view.removeEventListener("ended", check);
      view.removeEventListener("mute", check);
      view.removeEventListener("unmute", check);
      release();
      from?.disconnect();
      node.disconnect();
    });
    /** La phase : l'erreur du lecteur d'abord, puis ce que disent la piste et le lecteur. */
    const phaseNow = (): Exclude<SourceState, { readonly phase: "closed" }> => {
      const fault = readFault();
      if (fault !== null) return { phase: "lost", loss: fault.loss };
      return view.muted || readStatus().state === "buffering"
        ? { phase: "waiting" }
        : { phase: "ready" };
    };
    /** La scène peut être partie : son port ne répond plus, la source se ferme. */
    const readStatus = (): IEmbedSource["status"] => {
      try {
        return at.status;
      } catch {
        return IDLE;
      }
    };
    const readFault = (): IEmbedSource["fault"] => {
      try {
        return at.fault;
      } catch {
        return null;
      }
    };
    const check = (): void => {
      if (life.state.phase === "closed") return;
      // Arrêt du partage (le bandeau du navigateur), ou scène fermée.
      if (view.readyState !== "live" || stage.closed) {
        void life.close();
        return;
      }
      const next = phaseNow();
      const now = life.state;
      if (
        now.phase !== next.phase ||
        (now.phase === "lost" &&
          next.phase === "lost" &&
          now.loss !== next.loss)
      )
        life.become(next);
    };
    view.addEventListener("ended", check);
    view.addEventListener("mute", check);
    view.addEventListener("unmute", check);
    onClosed = check;
    onEvent = (event) => {
      if (event.type === "leaving") void life.close();
      else if (event.type === "status") {
        const next = readStatus().title;
        if (next !== title) {
          title = next;
          life.tell("label");
        }
        life.tell("transport");
        check();
      } else if (event.type === "fault") check();
    };
    check();
    if (life.state.phase === "closed")
      throw new EmbedError("aborted", "closed", "partage déjà arrêté");

    /** Un ordre au lecteur : sans effet une fois la source fermée, ou la scène partie. */
    const order = <A extends readonly unknown[]>(
      run: ((...args: A) => void) | null,
    ): ((...args: A) => void) | null =>
      run === null
        ? null
        : (...args) => {
            if (life.state.phase === "closed") return;
            try {
              run(...args);
            } catch {
              // La scène s'en va : sa fermeture suit, par `check`.
            }
          };
    /** Lu sur le port de la scène ; partie, elle ne répond plus : rien. */
    const read = <T>(get: () => T | null): T | null => {
      try {
        return get();
      } catch {
        return null;
      }
    };
    return {
      id: host.id,
      type: host.type,
      kind: site.restrictions.noProcessing
        ? "broadcast"
        : (ask.kind ?? "broadcast"),
      get label() {
        return ask.label ?? title ?? `${site.label} · ${media.id}`;
      },
      sound,
      image,
      transport: null,
      provider: site.name,
      get media() {
        return media;
      },
      restrictions: site.restrictions,
      get status() {
        return readStatus();
      },
      get fault() {
        return readFault();
      },
      controls: {
        get play() {
          return order(read(() => at.controls.play));
        },
        get pause() {
          return order(read(() => at.controls.pause));
        },
        get seek() {
          return order(read(() => at.controls.seek));
        },
      },
      async load(next) {
        if (life.state.phase === "closed")
          throw new SourceError("aborted", "source fermée");
        const { load } = at.controls;
        const wanted = provider.parse(next.url);
        if (wanted === null)
          throw new EmbedError(
            "missing",
            "address",
            `adresse non reconnue par ${site.label}`,
          );
        if (load === null)
          throw new SourceError(
            "unsupported",
            `le lecteur de ${site.label} ne change pas de média : ouvrez une autre source`,
          );
        const settle = host.rekey(`${site.name}:${wanted.id}`);
        try {
          load(wanted);
        } catch (e) {
          settle(false);
          throw new SourceError("failed", "le lecteur a refusé ce média", {
            cause: e,
          });
        }
        media = wanted;
        settle(true);
        life.tell("label");
        return "applied";
      },
      get state() {
        return life.state;
      },
      onChange: life.onChange,
      close: life.close,
    };
  };
}

const IDLE: IEmbedSource["status"] = {
  state: "idle",
  positionS: null,
  durationS: null,
  live: null,
  title: null,
  ad: null,
};
const closed = (): EmbedError =>
  new EmbedError(
    "aborted",
    "closed",
    "la fenêtre du lecteur a été fermée avant la fin",
  );
