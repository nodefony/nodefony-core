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
import {
  PLAYLIST,
  decoded,
  isCapability,
  json,
  queryOf,
  ranged,
  readsFields,
  report,
  toResponse,
  unreadable,
} from "./reply";
import type { HlsQuery, IHlsReply, PaffCapability } from "./reply";
import { openTsVod, readTsVodSegment, tsVodSegment } from "./tsVod";
import type { ITsVod, ITsVodOptions, ITsVodSource } from "./tsVod";

/** Ce que l'application fournit à l'assistant ; seul `open` est requis. */
export interface IHlsAssistantOptions extends ITsVodOptions {
  /**
   * La source d'un identifiant ; `null` : inconnu (404). Appelée une fois par
   * identifiant tant qu'il reste parmi les `keep` derniers servis ; ensuite,
   * son `close` est appelé : un fichier ouvert ici s'y referme.
   */
  open(id: string): Promise<ITsVodSource | null>;
  /**
   * La variante ré-encodée (sans trames séparées) d'une source PAFF, fournie
   * par l'application ; `null` : pas (encore) prête — la copie est servie.
   */
  reencode?(id: string, original: ITsVod): Promise<ITsVodSource | null>;
  /**
   * Une source a échoué (réponse 502), ou son `close` : l'erreur entière, pour le journal. Le
   * client, lui, ne reçoit qu'un texte fixe.
   */
  onError?(id: string, error: unknown): void;
  /** Relectures gardées ouvertes ; 4 par défaut. */
  readonly keep?: number | undefined;
  /** Lire d'avance le segment suivant ; `true` par défaut. */
  readonly prefetch?: boolean | undefined;
}

/**
 * L'assistant en service : `respond` pour un contrôleur, `handle` aux normes
 * Fetch.
 */
export interface IHlsAssistant {
  /**
   * Répond à `{id}/{file}` : `index.m3u8` ou `{n}.ts`.
   *
   * @param query - les paramètres de la requête (`paff`, `entry`, `at`)
   * @param range - l'en-tête `Range` de la requête : un segment part en `206`
   *   ou `416` (la pile média d'Apple lit par plages)
   */
  respond(
    id: string,
    file: string,
    query?: HlsQuery,
    range?: string,
  ): Promise<IHlsReply>;
  /**
   * Aux normes Fetch : répond si l'URL finit par `{id}/index.m3u8` ou
   * `{id}/{n}.ts`, sinon `null` (la requête n'est pas pour l'assistant).
   */
  handle(request: Request): Promise<Response | null>;
  /** Oublie un identifiant (effacé, modifié), ou tout. */
  forget(id?: string): void;
}

const SEGMENT = /^(\d{1,6})\.ts$/;
const TAIL = /\/([^/]+)\/(index\.m3u8|\d{1,6}\.ts)$/;

interface IOpened {
  vod: Promise<ITsVod | null>;
  at: number;
  /** Segments lus d'avance (octets bruts), pris une seule fois. */
  ahead: Map<number, Promise<Uint8Array<ArrayBuffer>>>;
  /**
   * Le dernier segment servi : une pile qui le demande par plages (`Range`)
   * ne le fait pas relire sur la source à chaque plage.
   */
  last?: { n: number; body: Uint8Array<ArrayBuffer> };
  /** L'identifiant, pour dire quel `close` a échoué. */
  readonly id: string;
  /** Lectures en cours : la source ne se ferme pas sous elles. */
  users: number;
  /** Plus gardée : à fermer dès que `users` vaut 0. */
  dropped: boolean;
  /** La source à fermer ; retirée au moment de le faire, une seule fois. */
  source?: ITsVodSource | undefined;
}

/**
 * Sert des fichiers MPEG-TS en VOD HLS, sans ré-encoder. Un direct : {@link
 * createHlsLiveRelay}. Les droits se contrôlent avant.
 */
export function createHlsAssistant(
  options: IHlsAssistantOptions,
): IHlsAssistant {
  const keep = Math.max(1, options.keep ?? 4);
  const prefetch = options.prefetch ?? true;
  /** Par clé : `id`, ou `id` + `#reencoded`. */
  const opened = new Map<string, IOpened>();

  /** Ferme la source si plus personne ne la garde ni ne la lit. */
  const settle = (p: IOpened): void => {
    if (!p.dropped || p.users > 0) return;
    const { source } = p;
    p.source = undefined;
    if (source?.close === undefined) return;
    const failed = (error: unknown): void => report(options, p.id, error);
    try {
      Promise.resolve(source.close()).catch(failed);
    } catch (error) {
      failed(error);
    }
  };

  const hold = (p: IOpened): IOpened => {
    p.users += 1;
    return p;
  };

  const release = (p: IOpened): void => {
    p.users -= 1;
    settle(p);
  };

  /** Ne garde plus la relecture de cette clé. */
  const drop = (key: string): void => {
    const entry = opened.get(key);
    if (entry === undefined) return;
    opened.delete(key);
    entry.dropped = true;
    settle(entry);
  };

  const remember = (
    key: string,
    id: string,
    load: () => Promise<ITsVodSource | null>,
  ): IOpened => {
    const known = opened.get(key);
    if (known !== undefined) {
      known.at = Date.now();
      return known;
    }
    const start = async (): Promise<ITsVod | null> => {
      const source = await load();
      if (source === null) return null;
      entry.source = source;
      return openTsVod(source, options);
    };
    const entry: IOpened = {
      vod: Promise.resolve(null),
      at: Date.now(),
      ahead: new Map(),
      id,
      users: 1, // l'ouverture elle-même
      dropped: false,
    };
    entry.vod = start();
    opened.set(key, entry);
    // Un échec ou une absence ne sont pas gardés : la demande suivante réessaie.
    void (async () => {
      const vod = await entry.vod.catch(() => null);
      if (vod === null && opened.get(key) === entry) drop(key);
      release(entry);
    })();
    while (opened.size > keep) {
      let oldest: string | null = null;
      let at = Number.POSITIVE_INFINITY;
      for (const [k, v] of opened)
        if (v.at < at) {
          at = v.at;
          oldest = k;
        }
      if (oldest === null) break;
      drop(oldest);
    }
    return entry;
  };

  /**
   * La relecture à servir : la copie (`o`) ou la variante ré-encodée (`r`).
   * Le manifeste la choisit par la capacité ; ses segments la nomment (`v=`),
   * et elle tient pour eux : une variante prête en cours de lecture ne change
   * pas la source d'une lecture commencée, et le cache du navigateur ne
   * confond jamais les segments des deux (même numéro, autre découpage).
   */
  const playback = async (
    id: string,
    paff: PaffCapability | null,
    named: string | undefined,
    held: IOpened[],
  ): Promise<{ p: IOpened; v: "o" | "r" } | null> => {
    const original = hold(remember(id, id, () => options.open(id)));
    held.push(original);
    const vod = await original.vod;
    if (vod === null) return null;
    const wanted =
      named === "o" || named === "r"
        ? named
        : vod.fieldCoded !== true ||
            readsFields(paff) ||
            options.reencode === undefined
          ? "o"
          : "r";
    if (wanted === "o") return { p: original, v: "o" };
    const variant = hold(
      remember(
        `${id}#reencoded`,
        id,
        async () => (await options.reencode?.(id, vod)) ?? null,
      ),
    );
    held.push(variant);
    if ((await variant.vod) !== null) return { p: variant, v: "r" };
    // Segment nommé d'une variante disparue : rien à servir à sa place.
    return named === "r" ? null : { p: original, v: "o" };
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
    if (!prefetch || p.dropped) return;
    if (n >= vod.segments.length || p.ahead.has(n)) return;
    p.ahead.clear();
    hold(p);
    const bytes = readTsVodSegment(vod, n);
    // Un échec d'avance n'est pas une erreur : le segment sera relu à la demande.
    bytes.then(
      () => release(p),
      () => {
        p.ahead.delete(n);
        release(p);
      },
    );
    p.ahead.set(n, bytes);
  };

  const answer = async (
    id: string,
    file: string,
    query: HlsQuery,
  ): Promise<IHlsReply> => {
    const declared = query["paff"];
    const paff = isCapability(declared) ? declared : null;
    const n = SEGMENT.exec(file);
    if (file !== "index.m3u8" && n === null)
      return json(404, "fichier inconnu");
    const held: IOpened[] = [];
    try {
      // Un manifeste choisit ; un segment suit le choix nommé dans son URL.
      const chosen = await playback(
        id,
        paff,
        n === null ? undefined : query["v"],
        held,
      );
      const p = chosen?.p ?? null;
      const vod = p === null ? null : await p.vod;
      if (chosen === null || p === null || vod === null)
        return json(404, "source inconnue");
      if (n === null) {
        const suffix = `?${paff === null ? "" : `paff=${paff}&`}v=${chosen.v}`;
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
      let body: Uint8Array<ArrayBuffer>;
      if (entry === null && p.last?.n === index) body = p.last.body;
      else {
        body = tsVodSegment(vod, index, await take(p, vod, index), entry);
        // Un segment d'arrivée dépend de `at` : jamais gardé.
        if (entry === null) p.last = { n: index, body };
      }
      readAhead(p, vod, index + 1);
      return {
        status: 200,
        headers: {
          "content-type": "video/mp2t",
          // Un segment d'arrivée dépend de `at` : jamais gardé.
          "cache-control":
            entry === null ? "private, max-age=3600" : "no-store",
        },
        body,
      };
    } catch (error) {
      report(options, id, error);
      return unreadable();
    } finally {
      for (const p of held) release(p);
    }
  };

  const respond = async (
    id: string,
    file: string,
    query: HlsQuery = {},
    range?: string,
  ): Promise<IHlsReply> => ranged(await answer(id, file, query), range);

  return {
    respond,
    async handle(request) {
      const url = new URL(request.url);
      const tail = TAIL.exec(url.pathname);
      const name = tail?.at(1);
      const file = tail?.at(2);
      if (name === undefined || file === undefined) return null;
      const id = decoded(name);
      if (id === null) return toResponse(json(400, "adresse invalide"));
      return toResponse(
        await respond(
          id,
          file,
          queryOf(url),
          request.headers.get("range") ?? undefined,
        ),
      );
    },
    forget(id) {
      if (id === undefined) for (const key of opened.keys()) drop(key);
      else {
        drop(id);
        drop(`${id}#reencoded`);
      }
    },
  };
}
