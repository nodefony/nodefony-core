/**
 * La DIFFUSION d'une sortie (ADR `socle-et-kits.md`, § 3.5) : une piste de son
 * et une piste d'image, confiées à un pilote de l'application ou d'un kit —
 * une diffusion en réseau, un enregistreur distant.
 *
 * Le pilote sait ouvrir une liaison et la fermer. Le reste est ici, le même
 * pour tous : l'état, la reprise après une coupure, l'ordre des ouvertures et
 * des fermetures (jamais deux liaisons à la fois), l'arrêt pendant une
 * ouverture.
 *
 * Les pistes restent à l'application : ni ce module ni un pilote ne les
 * arrête. Chargé à la demande par `loadDelivery` (`loadDelivery.ts`).
 */

/** Ce qui part. Le son : `output.stream.getAudioTracks()[0]` d'une sortie `stream` de la console. */
export interface IDeliveryFeed {
  /** La piste de son ; `null` : image seule. Elle reste à l'application. */
  readonly audio: MediaStreamTrack | null;
  /** La piste d'image ; `null` : son seul. Elle reste à l'application. */
  readonly video: MediaStreamTrack | null;
}

/** Ce que la diffusion donne au pilote à chaque ouverture. */
export interface IDeliveryHost {
  /** Interrompu dès que cette liaison n'est plus voulue, même pendant `open`. */
  readonly signal: AbortSignal;
  /** La liaison est tombée : elle est fermée, puis rouverte selon `retry`. Sans effet après la première fois. */
  readonly lost: (cause: unknown) => void;
}

/** Une liaison ouverte. */
export interface IDeliveryLink<Stats = unknown> {
  /** Change les pistes sans couper (`RTCRtpSender.replaceTrack`). Absent : la liaison est refaite. */
  readonly replace?: ((feed: IDeliveryFeed) => Promise<void>) | undefined;
  /** Ce que le pilote mesure (débit, pertes) ; lu à la demande. */
  readonly stats?: (() => Stats) | undefined;
  /** Rend tout ; appelé une fois. L'ouverture suivante l'attend, 5 s au plus. */
  readonly close: () => Promise<void> | void;
}

/**
 * Le pilote d'une diffusion, écrit par l'application ou un kit : il sait ouvrir
 * une liaison ; la lib tient l'état et les reprises. `Stats` : ce qu'il mesure.
 */
export interface IDeliveryDriver<Stats = unknown> {
  /** Nom à afficher. */
  readonly label: string;
  /** Tenue quand le son et l'image partent vraiment. Lever : la liaison a échoué. */
  readonly open: (
    feed: IDeliveryFeed,
    host: IDeliveryHost,
  ) => Promise<IDeliveryLink<Stats>>;
}

/**
 * `opening` : une liaison s'ouvre ; `live` : ça part ; `waiting` : tombée, une
 * reprise est prévue ; `failed` : tombée, sans reprise (`retry()` ou
 * `replace()` la relancent) ; `closed` : fermée pour de bon.
 */
export type DeliveryState =
  "opening" | "live" | "waiting" | "failed" | "closed";

/** Réglages d'une diffusion. */
export interface IDeliveryOptions {
  /**
   * L'attente (ms) avant l'essai `attempt` (1 : le premier après la chute) ;
   * `null` : ne plus essayer. Défaut : {@link deliveryBackoff}, sans fin.
   */
  readonly retry?:
    ((attempt: number, cause: unknown) => number | null) | undefined;
  /** L'état a changé. */
  readonly onChange?: ((state: DeliveryState) => void) | undefined;
}

/** Une diffusion en cours : son état, ses reprises, sa fin. */
export interface IDelivery<Stats = unknown> {
  /** Le nom donné par le pilote. */
  readonly label: string;
  /** L'état ; ses changements passent par `onChange`. */
  readonly state: DeliveryState;
  /** Pourquoi elle est tombée la dernière fois ; `null` quand elle est `live`. */
  readonly failure: unknown;
  /** Ce que dit le pilote ; `null` : rien, ou pas de liaison. */
  readonly stats: Stats | null;
  /** D'autres pistes. Sans coupure si le pilote le sait, sinon la liaison est refaite. Sans effet une fois fermée. */
  readonly replace: (feed: IDeliveryFeed) => Promise<void>;
  /** Réessaie tout de suite, depuis `waiting` ou `failed`. */
  readonly retry: () => void;
  /** Ferme pour de bon ; tenue quand la liaison est rendue. */
  readonly close: () => Promise<void>;
}

/** 1, 2, 4, 8, 16 puis 30 s : un choix de la lib, pas une valeur de norme. */
export const deliveryBackoff = (attempt: number): number =>
  Math.min(30_000, 1000 * 2 ** (attempt - 1));

/** Une liaison tenue moins longtemps n'efface pas les échecs d'avant : sinon, une liaison qui tombe sitôt ouverte serait refaite chaque seconde. */
const STEADY_MS = 30_000;
/** Une fermeture qui ne finit pas ne bloque pas la suite. */
const CLOSE_MS = 5000;

export function openDelivery<Stats>(
  driver: IDeliveryDriver<Stats>,
  feed: IDeliveryFeed,
  options: IDeliveryOptions = {},
): IDelivery<Stats> {
  const { retry = deliveryBackoff, onChange } = options;
  let state: DeliveryState = "opening";
  let failure: unknown = null;
  let link: IDeliveryLink<Stats> | null = null;
  let control = new AbortController();
  /** L'ouverture en cours, jusqu'à sa fin ; abandonnée, jusqu'à ce que sa liaison soit rendue. */
  let opening: Promise<void> | null = null;
  /** Tenue quand toutes les liaisons d'avant sont rendues. */
  let released: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let liveAt = 0;

  const set = (next: DeliveryState): void => {
    if (state === next) return;
    state = next;
    onChange?.(next);
  };
  const giveBack = (old: IDeliveryLink<Stats>): Promise<void> =>
    // Une fermeture qui échoue n'a plus personne à prévenir.
    Promise.resolve()
      .then(() => old.close())
      .catch(() => undefined);
  /** L'ouverture suivante attend `task`, {@link CLOSE_MS} au plus. */
  const holdFor = (task: Promise<void>): void => {
    let limit: ReturnType<typeof setTimeout> | undefined;
    const done = Promise.race([
      task,
      new Promise<void>((resolve) => {
        limit = setTimeout(resolve, CLOSE_MS);
      }),
    ]).finally(() => {
      clearTimeout(limit);
    });
    released = Promise.all([released, done]).then(() => undefined);
  };
  /** Quitte la liaison en cours, ouverte ou en train de s'ouvrir. */
  const leave = (): void => {
    clearTimeout(timer);
    control.abort();
    for (const t of [feed.audio, feed.video])
      t?.removeEventListener("ended", onEnded);
    if (link !== null) holdFor(giveBack(link));
    else if (opening !== null) holdFor(opening);
    link = null;
    opening = null;
  };
  const drop = (cause: unknown, again = true): void => {
    if (state === "live" && Date.now() - liveAt >= STEADY_MS) attempt = 0;
    leave();
    failure = cause;
    const wait = again ? retry(++attempt, cause) : null;
    if (wait !== null) timer = setTimeout(start, wait);
    set(wait === null ? "failed" : "waiting");
  };
  /** Une piste finie ne repart jamais (W3C Media Capture and Streams, `ended`) : réessayer n'y ferait rien. */
  function onEnded(): void {
    drop(new Error("la piste diffusée est finie"), false);
  }
  async function open(mine: AbortController): Promise<void> {
    const { signal } = mine;
    /** Relu à chaque attente : `leave()` a pu passer entre-temps. */
    const left = (): boolean => signal.aborted;
    await released;
    if (left()) return;
    const sent = feed;
    const tracks = [sent.audio, sent.video].filter((t) => t !== null);
    if (tracks.some((t) => t.readyState === "ended")) {
      onEnded();
      return;
    }
    for (const t of tracks) t.addEventListener("ended", onEnded);
    try {
      const opened = await driver.open(sent, {
        signal,
        lost: (cause) => {
          if (!left()) drop(cause);
        },
      });
      if (left()) {
        // Quittée pendant l'ouverture : rendue, jamais mise en service.
        await giveBack(opened);
        return;
      }
      link = opened;
      opening = null;
    } catch (cause) {
      if (!left()) {
        opening = null;
        drop(cause);
      }
      return;
    }
    failure = null;
    liveAt = Date.now();
    set("live");
  }
  function start(): void {
    control = new AbortController();
    set("opening");
    opening = open(control);
  }
  start();

  return {
    label: driver.label,
    get state() {
      return state;
    },
    get failure() {
      return failure;
    },
    get stats() {
      return link?.stats?.() ?? null;
    },
    async replace(next) {
      if (state === "closed") return;
      const current = link;
      const { signal } = control;
      if (state === "waiting") {
        feed = next; // la reprise prévue partira avec
        return;
      }
      if (current?.replace === undefined) {
        leave();
        feed = next;
        start();
        return;
      }
      for (const t of [feed.audio, feed.video])
        t?.removeEventListener("ended", onEnded);
      feed = next;
      for (const t of [feed.audio, feed.video])
        t?.addEventListener("ended", onEnded);
      try {
        await current.replace(next);
      } catch (cause) {
        if (!signal.aborted) drop(cause);
      }
    },
    retry() {
      if (state !== "waiting" && state !== "failed") return;
      clearTimeout(timer);
      start();
    },
    async close() {
      if (state !== "closed") {
        leave();
        set("closed");
      }
      await released;
    },
  };
}
