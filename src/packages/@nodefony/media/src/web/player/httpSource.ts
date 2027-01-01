/**
 * Une `IByteSource` (ADR `0034-media-contrat.md`, D15) sur un fichier HTTP, lu par
 * PLAGES : chaque `read` est une requête `Range: bytes=a-b` bornée
 * (RFC 9110 §14.2), jamais le fichier entier. Chargée à la demande avec les
 * sous-titres d'un fichier (`fileText.ts`) : une page HLS n'en paie rien.
 *
 * Exigences au serveur, vérifiées à l'ouverture :
 * - une réponse `206 Partial Content` (RFC 9110 §15.3.7) — un `200` dit
 *   qu'il ignore les plages : son corps (le fichier entier) est abandonné ;
 * - un `Content-Range: bytes a-b/taille` lisible (§14.4) : la taille du
 *   fichier en vient. Hors origine, la page ne le lit que si le serveur
 *   l'expose (`Access-Control-Expose-Headers: Content-Range`, Fetch).
 */
import type { IByteSource } from "../../format/core/types";

export interface IHttpSourceOptions {
  /** `fetch` à employer (tests, en-têtes d'authentification) ; le global par défaut. */
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal;
  /** Octets lus par la requête d'ouverture, gardés pour la première lecture. */
  readonly headBytes?: number;
}

/** `bytes a-b/taille` (RFC 9110 §14.4) → la taille ; `null` si illisible ou inconnue (`*`). */
export function contentRangeSize(header: string | null): number | null {
  const size = /^bytes \d+-\d+\/(\d+)$/u.exec(header?.trim() ?? "")?.[1];
  return size === undefined ? null : Number(size);
}

/** Une plage, ou l'échec : le serveur doit répondre `206` avec la plage demandée. */
async function range(
  get: typeof fetch,
  url: string,
  from: number,
  length: number,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; size: number | null }> {
  const response = await get(url, {
    headers: { Range: `bytes=${from}-${from + length - 1}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (response.status !== 206) {
    // Le fichier entier arriverait : on n'en lit rien.
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`plages HTTP refusées (${response.status}) : ${url}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    bytes: bytes.length > length ? bytes.subarray(0, length) : bytes,
    size: contentRangeSize(response.headers.get("Content-Range")),
  };
}

/**
 * Ouvre `url` par une première plage (`headBytes`, 64 Kio par défaut) : la
 * taille vient de son `Content-Range`. Lève si le serveur ne sert pas de
 * plage, ou si la taille reste illisible (CORS sans `Content-Range` exposé).
 */
export async function httpByteSource(
  url: string,
  options: IHttpSourceOptions = {},
): Promise<IByteSource & { readonly size: number }> {
  const get = options.fetch ?? fetch;
  const first = await range(
    get,
    url,
    0,
    options.headBytes ?? 65_536,
    options.signal,
  );
  if (first.size === null)
    throw new Error(`taille inconnue (Content-Range illisible) : ${url}`);
  const size = first.size;
  const head = first.bytes;
  return {
    size,
    async read(offset, length, signal) {
      const end = Math.min(offset + length, size);
      if (end <= offset) return new Uint8Array(0);
      if (end <= head.length) return head.subarray(offset, end);
      return (await range(get, url, offset, end - offset, signal)).bytes;
    },
  };
}
