/**
 * L'assistant serveur du lecteur (ADR `0035-media-lecteur-generique.md`, § d, étape 5) :
 * il sert à `<nodefony-player>` (et à tout lecteur HLS) une VOD prête à lire,
 * tirée d'un fichier MPEG-TS et de ses images clés.
 *
 * - **Le contrat du lecteur** (`web/player/contract.ts`) : `paff=<capacité>`
 *   sur le manifeste, recopié sur chaque segment ; `entry=1&at=<ms>` sur le
 *   segment d'arrivée, réparé pour Chrome.
 * - **La variante PAFF** : un navigateur qui déclare ne pas décoder les trames
 *   séparées (`none`, ou rien déclaré) reçoit la variante ré-encodée, si
 *   l'application en fournit une (`reencode`) ; sinon, la copie.
 * - **Le démarrage rapide** (D0) : un premier segment court ; pendant qu'un
 *   segment part, le suivant est lu d'avance.
 *
 * Sans framework : {@link IHlsAssistant.respond} prend des valeurs simples et
 * rend une {@link IHlsReply} — un contrôleur la convertit en sa réponse ;
 * {@link IHlsAssistant.handle} fait le tout aux normes Fetch (`Request` →
 * `Response`). La lib ne lance aucun processus : le ré-encodage est celui de
 * l'application.
 */
import { vodPlaylist } from "../format/hls";
import { openTsVod, readTsVodSegment, tsVodSegment } from "./tsVod";
import type { ITsVod, ITsVodOptions, ITsVodSource } from "./tsVod";

/**
 * Ce que le navigateur sait décoder des trames séparées (contrat du lecteur ;
 * le même type que `PaffCapability` de `media/web/player`, vérifié par un test).
 */
export type PaffCapability = "native" | "merged" | "software" | "none";

const CAPABILITIES: ReadonlySet<string> = new Set<PaffCapability>([
  "native",
  "merged",
  "software",
  "none",
]);
const isCapability = (v: string | undefined): v is PaffCapability =>
  v !== undefined && CAPABILITIES.has(v);

export interface IHlsAssistantOptions extends ITsVodOptions {
  /**
   * La source d'un identifiant ; `null` : inconnu (404). Appelée une fois par
   * identifiant tant qu'il reste parmi les `keep` derniers servis.
   */
  open(id: string): Promise<ITsVodSource | null>;
  /**
   * La variante ré-encodée (sans trames séparées) d'une source PAFF, fournie
   * par l'application ; `null` : pas (encore) prête — la copie est servie.
   */
  reencode?(id: string, original: ITsVod): Promise<ITsVodSource | null>;
  /** Relectures gardées ouvertes ; 4 par défaut. */
  readonly keep?: number;
  /** Lire d'avance le segment suivant ; `true` par défaut. */
  readonly prefetch?: boolean;
}

/** Une réponse, sans framework : statut, en-têtes, corps. */
export interface IHlsReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array<ArrayBuffer> | string;
}

/** La requête : `paff`, `entry`, `at` (les autres paramètres sont ignorés). */
export type HlsQuery = Readonly<Record<string, string | undefined>>;

export interface IHlsAssistant {
  /**
   * Répond à `{id}/{file}` : `index.m3u8` ou `{n}.ts`.
   *
   * @param query - les paramètres de la requête (`paff`, `entry`, `at`)
   */
  respond(id: string, file: string, query?: HlsQuery): Promise<IHlsReply>;
  /**
   * Aux normes Fetch : répond si l'URL finit par `{id}/index.m3u8` ou
   * `{id}/{n}.ts`, sinon `null` (la requête n'est pas pour l'assistant).
   */
  handle(request: Request): Promise<Response | null>;
  /** Oublie un identifiant (effacé, modifié), ou tout. */
  forget(id?: string): void;
}

const PLAYLIST = "application/vnd.apple.mpegurl";
const SEGMENT = /^(\d{1,6})\.ts$/;
const TAIL = /\/([^/]+)\/(index\.m3u8|\d{1,6}\.ts)$/;

const json = (status: number, error: string): IHlsReply => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({ error }),
});

/** Le lecteur peut-il lire la copie d'une source PAFF ? */
const readsFields = (paff: PaffCapability | null): boolean =>
  paff === "native" || paff === "merged" || paff === "software";

interface IOpened {
  vod: Promise<ITsVod | null>;
  at: number;
  /** Segments lus d'avance (octets bruts), pris une seule fois. */
  ahead: Map<number, Promise<Uint8Array<ArrayBuffer>>>;
}

export function createHlsAssistant(
  options: IHlsAssistantOptions,
): IHlsAssistant {
  const keep = Math.max(1, options.keep ?? 4);
  const prefetch = options.prefetch ?? true;
  /** Par clé : `id`, ou `id` + `#reencoded`. */
  const opened = new Map<string, IOpened>();

  const remember = (
    key: string,
    load: () => Promise<ITsVod | null>,
  ): IOpened => {
    const known = opened.get(key);
    if (known !== undefined) {
      known.at = Date.now();
      return known;
    }
    const entry: IOpened = { vod: load(), at: Date.now(), ahead: new Map() };
    opened.set(key, entry);
    // Un échec ou une absence ne sont pas gardés : la demande suivante réessaie.
    const drop = (): void => {
      if (opened.get(key) === entry) opened.delete(key);
    };
    entry.vod.then((v) => (v === null ? drop() : undefined), drop);
    while (opened.size > keep) {
      let oldest: string | null = null;
      let at = Number.POSITIVE_INFINITY;
      for (const [k, v] of opened)
        if (v.at < at) {
          at = v.at;
          oldest = k;
        }
      if (oldest === null) break;
      opened.delete(oldest);
    }
    return entry;
  };

  const openSource = async (
    source: ITsVodSource | null,
  ): Promise<ITsVod | null> =>
    source === null ? null : openTsVod(source, options);

  /** La relecture à servir pour cette capacité : la copie, ou la variante ré-encodée. */
  const playback = async (
    id: string,
    paff: PaffCapability | null,
  ): Promise<IOpened | null> => {
    const original = remember(id, async () =>
      openSource(await options.open(id)),
    );
    const vod = await original.vod;
    if (vod === null) return null;
    if (
      vod.fieldCoded !== true ||
      readsFields(paff) ||
      options.reencode === undefined
    )
      return original;
    const variant = remember(`${id}#reencoded`, async () =>
      openSource((await options.reencode?.(id, vod)) ?? null),
    );
    return (await variant.vod) === null ? original : variant;
  };

  const take = (
    p: IOpened,
    vod: ITsVod,
    n: number,
  ): Promise<Uint8Array<ArrayBuffer>> => {
    const ready = p.ahead.get(n);
    p.ahead.delete(n);
    // Lu d'avance, ou relu si la lecture d'avance a échoué.
    return ready === undefined
      ? readTsVodSegment(vod, n)
      : ready.catch(() => readTsVodSegment(vod, n));
  };

  const readAhead = (p: IOpened, vod: ITsVod, n: number): void => {
    if (!prefetch || n >= vod.segments.length || p.ahead.has(n)) return;
    p.ahead.clear();
    const bytes = readTsVodSegment(vod, n);
    // Un échec d'avance n'est pas une erreur : le segment sera relu à la demande.
    bytes.catch(() => p.ahead.delete(n));
    p.ahead.set(n, bytes);
  };

  const respond = async (
    id: string,
    file: string,
    query: HlsQuery = {},
  ): Promise<IHlsReply> => {
    const declared = query["paff"];
    const paff = isCapability(declared) ? declared : null;
    const n = SEGMENT.exec(file);
    if (file !== "index.m3u8" && n === null)
      return json(404, "fichier inconnu");
    try {
      const p = await playback(id, paff);
      const vod = p === null ? null : await p.vod;
      if (p === null || vod === null) return json(404, "source inconnue");
      if (n === null) {
        const suffix = paff === null ? "" : `?paff=${paff}`;
        return {
          status: 200,
          // La variante peut changer (ré-encodage prêt) : revalider.
          headers: { "content-type": PLAYLIST, "cache-control": "no-cache" },
          body: vodPlaylist(vod.segments, (i) => `${i}.ts${suffix}`),
        };
      }
      const index = Number(n[1]);
      if (index >= vod.segments.length) return json(404, "segment inconnu");
      const entry =
        query["entry"] === "1"
          ? Math.max(0, Number(query["at"] ?? 0) || 0)
          : null;
      const raw = await take(p, vod, index);
      readAhead(p, vod, index + 1);
      return {
        status: 200,
        headers: {
          "content-type": "video/mp2t",
          // Un segment d'arrivée dépend de `at` : jamais gardé.
          "cache-control":
            entry === null ? "private, max-age=3600" : "no-store",
        },
        body: tsVodSegment(vod, index, raw, entry),
      };
    } catch (error) {
      return json(
        502,
        error instanceof Error ? error.message : "source illisible",
      );
    }
  };

  return {
    respond,
    async handle(request) {
      const url = new URL(request.url);
      const tail = TAIL.exec(url.pathname);
      if (tail === null) return null;
      const query: Record<string, string> = {};
      for (const [k, v] of url.searchParams) query[k] = v;
      let id: string;
      try {
        id = decodeURIComponent(tail[1]);
      } catch {
        return new Response(JSON.stringify({ error: "adresse invalide" }), {
          status: 400,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      const reply = await respond(id, tail[2], query);
      return new Response(reply.body, {
        status: reply.status,
        headers: reply.headers,
      });
    },
    forget(id) {
      if (id === undefined) opened.clear();
      else {
        opened.delete(id);
        opened.delete(`${id}#reencoded`);
      }
    },
  };
}
