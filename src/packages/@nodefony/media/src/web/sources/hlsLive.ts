/**
 * Le code d'un flux HLS (`hls.ts`), chargé à la demande avec le lecteur.
 *
 * UN `<video>`, UN lecteur, UN nœud pour toute la vie de la source : le
 * lecteur relit l'adresse à chaque `reload()`. Changer de liste, c'est donc
 * baisser le son, recharger, le remonter à la première image.
 *
 *   <video> ─ (ou ses octets décodés) ─ sortie (stable, stéréo) ─ tranche
 */
import { hlsRenditionOf, hlsVariantOf } from "../../model/hlsPlaylist";
import type { ILiveAudio } from "../container/live";
import { isWebKit } from "../engine/deviceEntry";
import { fromVideo } from "../mixer/sources";
import { createPlayer } from "../player/createPlayer";
import { loadHls } from "../player/engines/hlsjs";
import type { HlsAttach } from "../player/engines/hlsjs";
import { hlsAudioFeed, hlsVideoFeed } from "../player/hlsAudioFeed";
import { PlayerError } from "../player/types";
import type { IPlayerState } from "../player/types";
import { FADED_MS, fadeTo, pause } from "./fades";
import type {
  IHlsAddress,
  IHlsAsk,
  IHlsAudioRendition,
  IHlsHandle,
  IHlsOptions,
  IHlsSettings,
  IHlsSource,
  IHlsVariant,
} from "./hls";
import { sourceLife } from "./lifecycle";
import { patched } from "./patched";
import { refusalOf } from "./refusal";
import { SourceError } from "./types";
import type {
  ISourceHost,
  SourceLoss,
  SourceRefusal,
  SourceTracks,
} from "./types";

/** Le lecteur a déjà réessayé plusieurs fois : ensuite, une reprise de temps en temps (ms). */
const RETRY_MS = 15_000;
/** Remise en pause si vite après une relance : une autre application tient le son. */
const FOUGHT_MS = 5000;
/** `HTMLMediaElement.HAVE_FUTURE_DATA` (HTML §4.8.11.7). */
const HAVE_FUTURE_DATA = 3;

/** L'instance hls.js, vue par le branchement du lecteur : lui seul nomme hls.js. */
type Engine = Parameters<HlsAttach>[0];

const FAULT = {
  unsupported: "unsupported",
  network: "network",
  stalled: "network",
  decode: "format",
  "no-picture": "format",
} as const satisfies Record<PlayerError["reason"], SourceRefusal>;
const refused = (e: unknown): SourceError =>
  e instanceof PlayerError
    ? new SourceError(FAULT[e.reason], e.message, { cause: e })
    : refusalOf(e);
const lossOf = (e: PlayerError): SourceLoss => {
  const reason = FAULT[e.reason];
  return reason === "unsupported" ? "format" : reason;
};

/** Deux listes, ou deux de leurs lignes, disent-elles la même chose ? */
const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

type OpenHls = (ask: IHlsAsk, host: ISourceHost) => Promise<IHlsHandle>;
/**
 * Charge tout ce qu'une ouverture demande (hls.js, le décodeur du son) :
 * ensuite `openHls` lance la lecture sans rien attendre, dans le geste.
 */
export async function hlsOpener(options: IHlsOptions = {}): Promise<OpenHls> {
  const path = options.sound ?? "auto";
  const [HlsClass, decoder, imager] = await Promise.all([
    (options.player?.loadHls ?? loadHls)(),
    path === "decode" || (path === "auto" && isWebKit())
      ? import("../container/live")
      : null,
    options.image === "decode" && typeof VideoDecoder !== "undefined"
      ? import("../container/liveVideo")
      : null,
  ]);
  const ready: IHlsOptions = {
    ...options,
    player: { ...options.player, loadHls: () => Promise.resolve(HlsClass) },
  };
  return (ask, host) => openHls(ask, host, ready, decoder, imager);
}

async function openHls(
  ask: IHlsAsk,
  host: ISourceHost,
  options: IHlsOptions,
  decoder: typeof import("../container/live") | null,
  imager: typeof import("../container/liveVideo") | null,
): Promise<IHlsHandle> {
  const { context } = host;
  const video = document.createElement("video");
  video.playsInline = true;
  const out = context.createGain();
  out.gain.value = 0;
  // Stéréo, toujours : un rendu 5.1 y est replié.
  out.channelCount = 2;
  out.channelCountMode = "explicit";
  // Un élément dont personne ne tire le son n'avance pas (mesuré dans Chrome).
  const pull = context.createGain();
  pull.gain.value = 0;
  out.connect(pull).connect(context.destination);
  // Le son passe à côté de l'élément : muet une fois pour toutes (le rendre
  // audible hors d'un geste le mettrait en pause sous WebKit).
  if (decoder !== null) video.muted = true;
  const shot = fromVideo(video);
  /** L'image décodée par la lib, qui rend `shot` tant qu'elle n'en a pas. */
  const picked =
    imager?.openLiveVideo({ element: video, fallback: shot }) ?? null;
  let node: AudioNode | null = null;
  let decoded: ILiveAudio | null = null;
  let aimed: 0 | 1 = 0;
  const fade = (to: 0 | 1): void => {
    if (to === aimed) return;
    aimed = to;
    fadeTo(context, out, to);
  };

  /** Ce que le lecteur charge ; et ce qui est à l'antenne, à quoi l'on revient. */
  let target: IHlsAddress = ask;
  let shown: IHlsAddress = ask;
  let settings: IHlsSettings = { variant: "auto", audio: null };
  /** Ceux d'avant un changement de liste : un refus les rend. */
  let held = { settings, endList: false };
  /** Le rang de la variante gardée, tel que le lecteur le sait. */
  let level: number | null = null;
  /** La langue du rendu entendu. */
  let lang: string | null = null;
  let variants: readonly IHlsVariant[] = [];
  /** Le rang de chacune chez hls.js : une ligne illisible n'est pas une variante. */
  let ranks: readonly number[] = [];
  let renditions: readonly IHlsAudioRendition[] = [];
  let playlistType: IHlsSource["playlistType"] = null;
  let endList = false;
  let playing: IHlsVariant | null = null;
  /** L'instance hls.js du chargement en cours : LUE, jamais pilotée. */
  let hls: Engine | null = null;
  /** Cette instance a choisi son rendu : reste à y reprendre celui de la personne. */
  let toAlign = false;
  let opened = false;
  /** Un changement de liste est en cours : lui seul dit l'état. */
  let loading = false;
  let attempt = new AbortController();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let resumed = -Infinity;

  const life = sourceLife(async () => {
    attempt.abort();
    clearTimeout(retry);
    document.removeEventListener("visibilitychange", back);
    if (opened) {
      fade(0);
      await pause(FADED_MS);
    }
    picked?.close();
    player.destroy();
    await decoded?.close();
    node?.disconnect();
    out.disconnect();
    pull.disconnect();
    // La connexion et le décodeur sont rendus tout de suite (HTML).
    video.removeAttribute("src");
    video.load();
  });

  // ── Ce que la norme décrit ──
  /** `undefined` : le flux ne l'a pas. */
  const rankOfVariant = (
    v: IHlsSettings["variant"],
  ): number | null | undefined =>
    v === "auto" ? null : ranks[variants.findIndex((x) => same(x, v))];
  /** Au lecteur seulement si le rang change : il recharge ce qui est d'avance. */
  const keep = (rank: number | null): void => {
    if (rank === level) return;
    level = rank;
    player.setLevel(rank);
  };
  const readLevels = (levels: Engine["levels"]): void => {
    const next: IHlsVariant[] = [];
    const at: number[] = [];
    levels.forEach((l, rank) => {
      const v = hlsVariantOf(l.attrs);
      if (v === null) return;
      next.push(v);
      at.push(rank);
    });
    if (same(next, variants) && same(at, ranks)) return;
    variants = next;
    ranks = at;
    const { variant } = settings;
    if (variant !== "auto") {
      // La même ligne, à un autre rang peut-être.
      const rank = rankOfVariant(variant);
      if (rank === undefined) settings = { ...settings, variant: "auto" };
      keep(rank ?? null);
      life.tell("settings");
    }
    life.tell("stream");
  };
  /** Plus de rendu choisi : celui du flux, ici et au prochain chargement. */
  const freeAudio = (): void => {
    settings = { ...settings, audio: null };
    player.setAudioTrack(null);
    life.tell("settings");
  };
  const readAudio = (tracks: Engine["allAudioTracks"]): void => {
    const next = tracks.map((t) => hlsRenditionOf(t.attrs));
    if (same(next, renditions)) return;
    renditions = next;
    life.tell("stream");
  };
  /**
   * Un décodeur NEUF par instance hls.js, dont les dates repartent de zéro :
   * gardé, il mêlerait les deux sons, et une erreur y serait définitive.
   */
  const listen = ({ openLiveAudio }: NonNullable<typeof decoder>) => {
    void decoded?.close();
    const mine = openLiveAudio({ context, element: video, mute: false });
    mine.node.connect(out);
    mine.on("error", () => {
      if (mine === decoded && opened && !loading) lose("format");
    });
    decoded = mine;
    return hlsAudioFeed(mine);
  };
  const attach: HlsAttach = (engine, HlsClass) => {
    const { Events } = HlsClass;
    hls = engine;
    toAlign = false;
    playing = null;
    engine.on(Events.MANIFEST_PARSED, () => {
      readLevels(engine.levels);
      readAudio(engine.allAudioTracks);
      const { audio } = settings;
      if (audio !== null && !renditions.some((r) => r.name === audio.name))
        freeAudio();
    });
    engine.on(Events.LEVELS_UPDATED, () => {
      readLevels(engine.levels);
    });
    // Avant le lecteur, qui l'annonce ensuite : jusque-là, sa piste est
    // celle du chargement PRÉCÉDENT.
    engine.once(Events.AUDIO_TRACK_SWITCHING, () => {
      toAlign = true;
    });
    engine.on(Events.LEVEL_SWITCHED, (_, { level: rank }) => {
      const was = playing?.frameRate;
      const at = ranks.indexOf(rank);
      const now = at < 0 ? undefined : variants.at(at);
      playing = now ?? null;
      if (now?.frameRate !== was) life.tell("image");
    });
    engine.on(Events.LEVEL_LOADED, (_, { details }) => {
      const type =
        details.type === "EVENT" || details.type === "VOD"
          ? details.type
          : null;
      if (type === playlistType && endList === !details.live) return;
      playlistType = type;
      endList = !details.live;
      life.tell("stream");
    });
    const off = decoder === null ? null : listen(decoder)(engine, HlsClass);
    picked?.restart();
    const offImage =
      picked === null ? null : hlsVideoFeed(picked)(engine, HlsClass);
    return () => {
      hls = null;
      off?.();
      offImage?.();
    };
  };

  /** Le rang, dans la liste du moment, du rendu voulu ; −1 : le flux ne l'a pas. */
  const rankOf = ({
    groupId,
    name,
  }: NonNullable<IHlsSettings["audio"]>): number => {
    const list = hls?.audioTracks ?? [];
    const exact = list.findIndex(
      ({ attrs }) => attrs["GROUP-ID"] === groupId && attrs.NAME === name,
    );
    return exact >= 0 ? exact : list.findIndex((t) => t.attrs.NAME === name);
  };
  /** Une instance neuve part sur la langue ; le rendu exact se reprend ici. */
  const align = (state: IPlayerState): void => {
    const { audio } = settings;
    if (audio === null || !toAlign || state.audioTrack === null) return;
    toAlign = false;
    const rank = rankOf(audio);
    if (rank < 0) freeAudio();
    else if (String(rank) !== state.audioTrack)
      player.setAudioTrack(String(rank));
  };

  // ── Le lecteur ──
  const player = createPlayer(video, {
    ...options.player,
    engine: "hlsjs",
    // Relue à chaque chargement.
    source: {
      get url() {
        return target.url;
      },
      get live() {
        return !endList;
      },
      entry: options.entry === true,
    },
    hlsAttach: attach,
  });
  const again = (): void => {
    player.play().catch(() => undefined);
    player.reload();
  };
  const lose = (loss: SourceLoss, forGood = false): void => {
    if (life.state.phase === "closed") return;
    clearTimeout(retry);
    // Onglet caché et vue en pause : recharger n'y changerait rien, `back`
    // la relance au retour.
    if (!forGood && !(document.hidden && video.paused))
      retry = setTimeout(again, RETRY_MS);
    life.become({ phase: "lost", loss });
  };
  /**
   * À chaque chargement, dès qu'il se voit ; onglet caché, où Chrome ne
   * décode plus d'image, dès que l'élément joue. Peut se répéter.
   */
  const onAir = (run: () => void): (() => void) => {
    // Vue en pause (l'onglet caché d'un élément muet) : elle attend de jouer.
    let early = false;
    const off = player.on("firstframe", () => {
      early = video.paused;
      if (!early) run();
    });
    const played = (): void => {
      if (
        (document.hidden || early) &&
        !video.paused &&
        video.readyState >= HAVE_FUTURE_DATA
      ) {
        early = false;
        run();
      }
    };
    video.addEventListener("timeupdate", played);
    return () => {
      off();
      video.removeEventListener("timeupdate", played);
    };
  };
  /** Le chargement en cours est à l'antenne, ou refusé. */
  const picture = (signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      const leave = (): void => {
        for (const off of offs) off();
        signal.removeEventListener("abort", stop);
      };
      const stop = (): void => {
        leave();
        reject(new SourceError("aborted", "chargement annulé"));
      };
      const offs = [
        onAir(() => {
          leave();
          if (decoded?.state === "error")
            reject(new SourceError("format", "son refusé par le décodeur"));
          else resolve();
        }),
        player.on("error", (e) => {
          leave();
          reject(refused(e));
        }),
      ];
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop);
    });

  /** De retour à l'écran : ce que l'onglet caché avait laissé en pause repart. */
  const back = (): void => {
    if (document.hidden || !video.paused || video.ended) return;
    // Perdue pendant l'absence : reprendre la lecture ne suffirait pas.
    if (life.state.phase === "lost") {
      clearTimeout(retry);
      again();
      return;
    }
    player.play().then(
      () => {
        if (opened && !loading) fade(1);
      },
      () => undefined,
    );
  };
  // Dans le geste. Refusée ici, elle le resterait : le lecteur, lui, se tait.
  const allowed = new Promise<never>((_, reject) => {
    player.play().catch((e: unknown) => {
      const no = refused(e);
      if (no.reason === "denied") reject(no);
    });
  });
  /** L'élément tient son adresse : son son entre dans le moteur avant la première image. */
  const wired = new Promise<void>((resolve, reject) => {
    if (decoder !== null) {
      resolve();
      return;
    }
    video.addEventListener(
      "loadstart",
      () => {
        try {
          node = host.element(video, "mse");
          node.connect(out);
          resolve();
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      },
      { once: true },
    );
  });
  // Pas d'`AbortSignal.any` : Safari ne l'a que depuis la 17.4.
  const first = attempt;
  const quit = (): void => {
    first.abort();
  };
  if (host.signal.aborted) quit();
  else host.signal.addEventListener("abort", quit);
  document.addEventListener("visibilitychange", back);
  try {
    await Promise.race([
      allowed,
      Promise.all([wired, picture(attempt.signal)]),
    ]);
  } catch (e) {
    await life.close();
    throw refused(e);
  } finally {
    host.signal.removeEventListener("abort", quit);
  }
  opened = true;
  fade(1);

  onAir(() => {
    if (loading) return;
    clearTimeout(retry);
    fade(1);
  });
  // Relancée, mais la lecture lui est encore refusée : elle attend toujours.
  player.on("firstframe", () => {
    if (!loading && video.paused) lose("gone");
  });
  // Le lecteur recharge de lui-même : le son revient en fondu.
  player.on("retry", () => {
    fade(0);
  });
  player.on("error", (e) => {
    if (loading) return;
    fade(0);
    lose(lossOf(e), e.reason === "unsupported");
  });
  /** La langue entendue, une fois la piste vraiment choisie. */
  const hearLang = ({ phase, audioTracks, audioTrack }: IPlayerState): void => {
    if (phase !== "playing") return;
    const heard = audioTracks.find((t) => t.id === audioTrack)?.lang ?? "";
    const next = heard === "" ? null : heard;
    if (next === lang) return;
    lang = next;
    life.tell("sound");
  };
  player.subscribe((state) => {
    align(state);
    hearLang(state);
    if (loading) return;
    const { phase } = life.state;
    if (state.phase === "playing") {
      if (phase !== "ready") life.become({ phase: "ready" });
    } else if (
      phase === "ready" &&
      (state.phase === "loading" ||
        state.phase === "waiting" ||
        state.phase === "retrying")
    )
      life.become({ phase: "waiting" });
  });
  video.addEventListener("resize", () => {
    life.tell("image");
  });
  video.addEventListener("ended", () => {
    // Fini pour de bon (`EXT-X-ENDLIST`) : `load` seul le relance.
    if (!loading) lose("gone", true);
  });
  // Un direct ne se met pas en pause : une touche du système l'a fait à notre place.
  video.addEventListener("pause", () => {
    if (loading || video.ended || player.state.phase !== "paused") return;
    const now = performance.now();
    const fought = now - resumed < FOUGHT_MS;
    resumed = now;
    if (fought) lose("gone");
    else
      player.play().catch(() => {
        lose("gone");
      });
  });

  const tracks: SourceTracks = [
    {
      id: "main",
      label: "Son",
      get lang() {
        return lang;
      },
      layout: "stereo",
      node: out,
    },
  ];
  const source: IHlsSource = {
    id: host.id,
    type: host.type,
    kind: ask.kind ?? "music",
    get label() {
      return shown.label;
    },
    sound: tracks,
    image: {
      get width() {
        return video.videoWidth;
      },
      get height() {
        return video.videoHeight;
      },
      get frameRate() {
        return playing?.frameRate ?? null;
      },
      mixer: picked?.image ?? shot,
      screen: { kind: "video", element: video },
      thumbnail: null,
    },
    transport: null,
    get playlistType() {
      return playlistType;
    },
    get endList() {
      return endList;
    },
    get variants() {
      return variants;
    },
    get audioRenditions() {
      return renditions;
    },
    get settings() {
      return settings;
    },
    // Tout est vérifié avant de rien changer ; ce qui ne change pas ne l'est pas.
    async tune(patch) {
      if (life.state.phase === "closed") return "superseded";
      const next = patched(settings, patch);
      const { variant, audio } = next;
      const other = !same(variant, settings.variant);
      const rank = other ? rankOfVariant(variant) : level;
      const heard =
        audio === null ? null : { groupId: audio.groupId, name: audio.name };
      const choose = !same(heard, settings.audio);
      // Entre deux instances, la suivante reprendra le rendu voulu.
      const missing =
        choose &&
        heard !== null &&
        (hls === null
          ? !renditions.some((r) => r.name === heard.name)
          : rankOf(heard) === -1);
      if (rank === undefined || missing)
        throw new SourceError("missing", "ce flux n'a pas ce choix");
      if (other) keep(rank);
      if (choose && heard !== null) player.setAudioTrack(String(rankOf(heard)));
      else if (choose) {
        const main = hls?.audioTracks.findIndex((t) => t.default) ?? -1;
        player.setAudioTrack(String(Math.max(0, main)));
        player.setAudioTrack(null);
      }
      settings = { variant, audio: heard };
      life.tell("settings");
      return "applied";
    },
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
  };

  return {
    source,
    async load(to, key, onShown) {
      if (life.state.phase === "closed") return "superseded";
      const conclude = host.rekey(key);
      attempt.abort();
      attempt = new AbortController();
      const { signal } = attempt;
      if (!loading) held = { settings, endList };
      loading = true;
      clearTimeout(retry);
      if (life.state.phase === "ready") life.become({ phase: "waiting" });
      fade(0);
      await pause(FADED_MS, signal);
      try {
        if (!signal.aborted) {
          target = to;
          endList = false;
          settings = { ...settings, variant: "auto" };
          keep(null);
          again();
        }
        await picture(signal);
      } catch (e) {
        conclude(false);
        if (signal.aborted) return "superseded";
        loading = false;
        target = shown;
        ({ settings, endList } = held);
        // Rang de la liste du moment ; `readLevels` le reprend si elle change.
        keep(rankOfVariant(settings.variant) ?? null);
        again();
        life.tell("settings");
        throw e;
      }
      loading = false;
      shown = to;
      conclude(true);
      onShown?.();
      fade(1);
      life.become({ phase: "ready" });
      life.tell("label");
      life.tell("settings");
      return "applied";
    },
  };
}

/**
 * Pose les champs d'un fournisseur SUR la source, accesseurs compris : un
 * étalement (`{ ...source }`) les figerait, et une perte ne se verrait plus.
 * La source en est MODIFIÉE : un champ qui en enveloppe un autre (`close`,
 * `tune`) prend l'original AVANT, sinon il s'appellerait lui-même.
 */
export function extendSource<Source extends object, Extra extends object>(
  source: Source,
  extra: Extra,
): Source & Extra;
export function extendSource(source: object, extra: object): object {
  return Object.defineProperties(
    source,
    Object.getOwnPropertyDescriptors(extra),
  );
}
