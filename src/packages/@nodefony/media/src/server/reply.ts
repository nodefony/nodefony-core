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
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array<ArrayBuffer> | string;
}

/** La requête : `paff`, `entry`, `at` (les autres paramètres sont ignorés). */
export type HlsQuery = Readonly<Record<string, string | undefined>>;

export const PLAYLIST = "application/vnd.apple.mpegurl";

export const json = (status: number, error: string): IHlsReply => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({ error }),
});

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
