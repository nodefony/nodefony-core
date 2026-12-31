/**
 * Ce que partagent l'assistant VOD et le relais du direct : le contrat du
 * lecteur (capacité PAFF) et la forme d'une réponse, sans framework. Les
 * types publics sont réexportés par `index.ts`.
 */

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
export const isCapability = (v: string | undefined): v is PaffCapability =>
  v !== undefined && CAPABILITIES.has(v);

/** Le lecteur peut-il lire la copie d'une source PAFF ? */
export const readsFields = (paff: PaffCapability | null): boolean =>
  paff === "native" || paff === "merged" || paff === "software";

/** Une réponse, sans framework : statut, en-têtes, corps. */
export interface IHlsReply {
  /** Le statut HTTP. */
  readonly status: number;
  /** Les en-têtes à recopier tels quels. */
  readonly headers: Readonly<Record<string, string>>;
  /** Une chaîne pour une liste ou un refus, des octets pour un segment. */
  readonly body: Uint8Array<ArrayBuffer> | string;
}

/** La requête : `paff`, `entry`, `at`, et `viewer` pour un direct (les autres paramètres sont ignorés). */
export type HlsQuery = Readonly<Record<string, string | undefined>>;

export const PLAYLIST = "application/vnd.apple.mpegurl";

export const json = (status: number, error: string): IHlsReply => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({ error }),
});

/**
 * Une source qui a échoué : toujours le même texte pour le client. Le message
 * d'une erreur peut nommer un chemin ou une adresse interne : il va à
 * `onError`, jamais dans la réponse.
 */
export const unreadable = (): IHlsReply => json(502, "source illisible");

/** L'application est prévenue ; si son propre rappel échoue, la réponse part quand même. */
export function report(
  options: { onError?(id: string, error: unknown): void },
  id: string,
  error: unknown,
): void {
  try {
    options.onError?.(id, error);
  } catch {
    // Un journal en panne ne prive pas le lecteur de sa réponse.
  }
}

/** Les paramètres d'une URL, en valeurs simples. */
export function queryOf(url: URL): Record<string, string> {
  const query: Record<string, string> = {};
  for (const [k, v] of url.searchParams) query[k] = v;
  return query;
}

/** Une réponse simple en `Response` Fetch. */
export const toResponse = (reply: IHlsReply): Response =>
  new Response(reply.body, { status: reply.status, headers: reply.headers });

/** `decodeURIComponent`, ou `null` pour une adresse mal formée. */
export function decoded(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/**
 * La plage d'un en-tête `Range` (RFC 9110 §14.1.2), une seule, bornée à
 * `length` ; `"unsatisfiable"` : hors du corps (416) ; `null` : en-tête à
 * ignorer (autre unité, plusieurs plages, syntaxe invalide) — réponse
 * entière, comme le permet §14.2.
 */
export function byteRange(
  header: string,
  length: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (m === null) return null;
  const [, from = "", to = ""] = m;
  if (from === "" && to === "") return null;
  if (from === "") {
    const n = Number(to);
    if (n === 0 || length === 0) return "unsatisfiable";
    return { start: Math.max(0, length - n), end: length - 1 };
  }
  const start = Number(from);
  const end = to === "" ? Infinity : Number(to);
  if (end < start) return null;
  if (start >= length) return "unsatisfiable";
  return { start, end: Math.min(end, length - 1) };
}

/**
 * Une réponse d'octets, à la plage demandée : `206` et `Content-Range`, `416`
 * hors du corps ; toute réponse d'octets annonce `Accept-Ranges`. La pile
 * média d'Apple demande ses segments par plages.
 */
export function ranged(reply: IHlsReply, range?: string): IHlsReply {
  if (reply.status !== 200 || typeof reply.body === "string") return reply;
  const length = reply.body.length;
  const headers = { ...reply.headers, "accept-ranges": "bytes" };
  const r = range === undefined ? null : byteRange(range, length);
  if (r === null) return { ...reply, headers };
  if (r === "unsatisfiable")
    return {
      status: 416,
      headers: { "content-range": `bytes */${length}` },
      body: "",
    };
  return {
    status: 206,
    headers: {
      ...headers,
      "content-range": `bytes ${r.start}-${r.end}/${length}`,
    },
    body: reply.body.subarray(r.start, r.end + 1),
  };
}
